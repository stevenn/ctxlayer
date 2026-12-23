/**
 * Finds browser storage, and claude.ai's own, in the scripts of a page. Neither
 * works on the artifact host, and a page that swallows the error looks fine while it
 * forgets everything. The publishing replies name them, so the agent can convert the
 * page to shared data (`window.ctxlayer.data`) and publish again.
 *
 * It reads the text of inline scripts, so it also finds names in comments and in
 * libraries, and does not see scripts loaded from elsewhere.
 */

import { errMessage } from '../util/errors'

const KINDS: [name: string, pattern: RegExp][] = [
  ['localStorage', /\blocalStorage\b/],
  ['sessionStorage', /\bsessionStorage\b/],
  ['indexedDB', /\bindexedDB\b/],
  ['document.cookie', /\bdocument\.cookie\b/],
  ['window.claude', /\b(?:window|globalThis|self)\??\.claude\b/]
]

export interface StorageWarning {
  unsupported_storage?: string[]
  storage_warning?: string
}

/** Fields for a publishing reply; none when the page uses no such storage. */
export async function storageWarning(html: Uint8Array): Promise<StorageWarning> {
  let used: string[]
  try {
    used = await findStorageUse(html)
  } catch (err) {
    // The page is already published. A failed check must not say otherwise.
    console.warn('artifacts: storage check failed', { err: errMessage(err) })
    return {}
  }
  if (used.length === 0) return {}
  return {
    unsupported_storage: used,
    storage_warning:
      `The page's scripts mention ${used.join(', ')}, which does not work here: nothing is saved. ` +
      'Rewrite what should be kept to shared data and publish it again with `artifact` set. ' +
      '`window.ctxlayer.data`, from DOMContentLoaded: `await load()` gives `{ entries, canWrite }`, ' +
      '`await set(key, value, { personal })` saves, only from a click or key press, and ' +
      '`onChange(fn)` reports changes. Everyone who can open the page sees every entry with a ' +
      "name, `personal` ones too. So keep someone's own settings in memory, and ask the user when " +
      'it is unclear what may be shared. Data saved elsewhere does not come along. ' +
      'Change nothing if only a library uses it, or as a fallback outside ctxlayer. ' +
      'Tell the user what you changed and what is no longer remembered.'
  }
}

export async function findStorageUse(html: Uint8Array): Promise<string[]> {
  let scripts = ''
  let skip = false
  await new HTMLRewriter()
    .on('script', {
      element(el) {
        // Data, not code.
        skip = /json/i.test(el.getAttribute('type') ?? '')
        scripts += '\n'
      },
      text(chunk) {
        if (!skip) scripts += chunk.text
      }
    })
    .transform(new Response(html))
    .arrayBuffer()
  return KINDS.filter(([, pattern]) => pattern.test(scripts)).map(([name]) => name)
}
