/**
 * What an artifact page is allowed to do: the response headers on the artifact
 * host, and what is added to the page itself. The page is untrusted script, so
 * treat every loosening as a security change (docs/plan/P-artifacts.md, "Serving and isolation").
 *
 * `connect-src 'none'` and the image/media limits stop the page sending data
 * out. They do not stop it navigating ITSELF to another site; the app's own
 * `frame-src` does (apps/web/public/_headers + scripts/asset-headers.mjs).
 */

import {
  ARTIFACT_DATA_CHANGES_PER_MINUTE,
  ARTIFACT_DATA_MAX_BYTES,
  ARTIFACT_DATA_MAX_KEY,
  ARTIFACT_SANDBOX,
  PAGE_LINK_VERSION,
  QUOTE_CONTEXT_CHARS,
  QUOTE_MAX_CHARS
} from '@ctxlayer/shared'
import { pageScript } from './page-script'

// The script hosts Claude's own artifact guidance uses.
const SCRIPT_CDNS = [
  'https://cdnjs.cloudflare.com',
  'https://cdn.jsdelivr.net',
  'https://unpkg.com',
  'https://cdn.tailwindcss.com',
  'https://code.jquery.com'
].join(' ')

export const artifactPageHeaders = (publicBaseUrl: string) =>
  pageHeaders(frameAncestors(publicBaseUrl))

/** The same page in our own frame for visitors (public-route.ts), on this host. */
export const publicPageHeaders = (artifactHost: string) => ({
  ...pageHeaders(artifactHost),
  ...NOT_INDEXED
})

/** That frame. It has no script, and `frame-src` keeps the page inside it. */
export const publicFrameHeaders = (artifactHost: string): Record<string, string> => ({
  'content-security-policy': [
    `default-src 'none'`,
    `style-src 'unsafe-inline'`,
    `img-src 'self'`,
    `manifest-src 'self'`,
    `frame-src ${artifactHost}`,
    `form-action 'none'`,
    `base-uri 'none'`,
    `frame-ancestors 'none'`
  ].join('; '),
  ...COMMON_HEADERS,
  ...NOT_INDEXED
})

export const NOT_INDEXED = { 'x-robots-tag': 'noindex, nofollow, noarchive' }

const COMMON_HEADERS = {
  'content-type': 'text/html; charset=utf-8',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'cache-control': 'private, no-store'
}

function pageHeaders(ancestors: string): Record<string, string> {
  const csp = [
    `sandbox ${ARTIFACT_SANDBOX}`,
    `default-src 'none'`,
    `script-src 'unsafe-inline' 'unsafe-eval' blob: ${SCRIPT_CDNS}`,
    `style-src 'unsafe-inline' https://fonts.googleapis.com ${SCRIPT_CDNS}`,
    `font-src data: https://fonts.gstatic.com ${SCRIPT_CDNS}`,
    `img-src data: blob:`,
    `media-src data: blob:`,
    `worker-src blob:`,
    `connect-src 'none'`,
    `form-action 'none'`,
    `base-uri 'none'`,
    `frame-ancestors ${ancestors}`
  ].join('; ')
  return { 'content-security-policy': csp, ...COMMON_HEADERS }
}

/** The app origin; in local dev any localhost port, since Vite serves the SPA. */
function frameAncestors(publicBaseUrl: string): string {
  const url = new URL(publicBaseUrl)
  return url.hostname === 'localhost' ? 'https://localhost:*' : url.origin
}

const SKELETON =
  '<!doctype html><meta charset="utf-8">' +
  '<meta name="viewport" content="width=device-width, initial-scale=1">\n'

const UTF8_BOM = [0xef, 0xbb, 0xbf]

/**
 * The stored file as a complete document. Claude writes artifact files without
 * a doctype (claude.ai adds the skeleton when it publishes); without one the
 * page renders in quirks mode. The HTML parser creates html/head/body around
 * the added tags. A file that has a doctype is returned untouched.
 */
export function asDocument(html: Uint8Array): Uint8Array {
  // TextDecoder drops a leading BOM.
  const head = new TextDecoder().decode(html.subarray(0, 2048))
  if (/^<!doctype/i.test(head.replace(/^(?:\s+|<!--[\s\S]*?-->)*/, ''))) return html
  // A BOM after the skeleton would be page text, so it goes.
  const body = UTF8_BOM.every((b, i) => html[i] === b) ? html.subarray(3) : html
  const prefix = new TextEncoder().encode(SKELETON)
  const out = new Uint8Array(prefix.byteLength + body.byteLength)
  out.set(prefix)
  out.set(body, prefix.byteLength)
  return out
}

const LIMITS = {
  version: PAGE_LINK_VERSION,
  quoteMax: QUOTE_MAX_CHARS,
  contextMax: QUOTE_CONTEXT_CHARS,
  valueMax: ARTIFACT_DATA_MAX_BYTES,
  keyMax: ARTIFACT_DATA_MAX_KEY,
  changesPerMinute: ARTIFACT_DATA_CHANGES_PER_MINUTE
}

// The bundler wraps functions in its own `__name` helper, which a page lacks.
const scriptTag = (standalone: boolean) =>
  `\n<script>{const __name=(f)=>f;(${pageScript.toString()})(${JSON.stringify({ ...LIMITS, standalone })})}</script>`

/**
 * The page with ctxlayer's own script (page-script.js) at the end, where the parser
 * puts it in `body`. Only what is served has it: the stored file stays as published.
 * `standalone`: outside the viewer, where the page is told at once that it has no data.
 */
export function withPageScript(document: Uint8Array, { standalone = false } = {}): Uint8Array {
  const script = new TextEncoder().encode(scriptTag(standalone))
  const out = new Uint8Array(document.byteLength + script.byteLength)
  out.set(document)
  out.set(script, document.byteLength)
  return out
}
