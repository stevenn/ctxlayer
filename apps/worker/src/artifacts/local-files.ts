/**
 * Finds files on the author's computer that a page refers to. Only the HTML
 * file is published, so `images/logo.png` or `style.css` is a hole in the page
 * that nobody sees until they open it. The publishing replies name them, so the
 * agent can embed them and publish again.
 *
 * Files that a script loads while the page runs are not found.
 */

import { sanitizeUntrustedText } from '../mcp/provenance'
import { errMessage } from '../util/errors'

// What the browser loads by itself. `a[href]` is navigation, not a missing file.
const SOURCES: [selector: string, attribute: string][] = [
  ['img,script,source,video,audio,track,embed,iframe,input', 'src'],
  ['link', 'href'],
  ['video', 'poster'],
  ['object', 'data'],
  ['image,use', 'href'],
  ['image,use', 'xlink:href']
]
const LOADED_LINKS = /\b(stylesheet|icon|apple-touch-icon|preload|modulepreload|manifest)\b/i
const MAX_LISTED = 20
const MAX_LENGTH = 200

export interface LocalFilesWarning {
  missing_files?: string[]
  warning?: string
}

/** Fields for a publishing reply; none when the page is complete. */
export async function localFilesWarning(html: Uint8Array): Promise<LocalFilesWarning> {
  let files: string[]
  try {
    files = await findLocalFiles(html)
  } catch (err) {
    // The page is already published. A failed check must not say otherwise.
    console.warn('artifacts: local file check failed', { err: errMessage(err) })
    return {}
  }
  if (files.length === 0) return {}
  return {
    // From the page, which someone else may have written: it cannot carry our marker.
    missing_files: files
      .slice(0, MAX_LISTED)
      .map((f) => sanitizeUntrustedText(f.slice(0, MAX_LENGTH))),
    warning:
      `The page refers to ${files.length} local file(s) that were not published, so they will ` +
      'not load. Embed them in the HTML with a script (images as `data:` URIs, CSS and scripts ' +
      'inline) and publish it again with `artifact` set. If you cannot, tell the user.'
  }
}

export async function findLocalFiles(html: Uint8Array): Promise<string[]> {
  const found = new Set<string>()
  const add = (ref: string | null | undefined) => {
    const value = ref?.trim()
    if (value && isLocal(value)) found.add(value)
  }
  const addFromCss = (css: string) => {
    // No two parts may match the same character, or a page could keep this busy for minutes.
    for (const m of css.matchAll(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^()"'\s]{1,2048}))\s*\)/gi)) {
      add(m[1] ?? m[2] ?? m[3])
    }
    for (const m of css.matchAll(/@import\s+(?:"([^"]*)"|'([^']*)')/gi)) add(m[1] ?? m[2])
  }

  let css = ''
  const rewriter = new HTMLRewriter()
    .on('style', {
      text(chunk) {
        css += chunk.text
      }
    })
    .on('[style]', {
      element(el) {
        addFromCss((el.getAttribute('style') ?? '').replaceAll('&quot;', '"'))
      }
    })
    .on('img[srcset],source[srcset]', {
      element(el) {
        // Candidates are separated by a comma and a space; a data: URI has a bare comma.
        for (const item of (el.getAttribute('srcset') ?? '').split(/,\s+/)) {
          add(item.trim().split(/\s+/)[0])
        }
      }
    })
  for (const [selector, attribute] of SOURCES) {
    rewriter.on(selector, {
      element(el) {
        if (el.tagName === 'link' && !LOADED_LINKS.test(el.getAttribute('rel') ?? '')) return
        add(el.getAttribute(attribute))
      }
    })
  }
  await rewriter.transform(new Response(html)).arrayBuffer()
  addFromCss(css)
  return [...found]
}

/** A path, relative or absolute, rather than a URL or a spot in the page. */
function isLocal(ref: string): boolean {
  if (ref.startsWith('#') || ref.startsWith('//')) return false
  // `C:\logo.png` looks like a scheme of one letter.
  return /^(file:|[a-z]:[\\/])/i.test(ref) || !/^[a-z][a-z0-9+.-]*:/i.test(ref)
}
