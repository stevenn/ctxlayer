/**
 * On the artifact host, for anyone: `GET /_artifact/public/<id>` is a frame of our
 * own with a notice, `GET /_artifact/public/<id>/page` the artifact inside it.
 *
 * The frame is there because a page is untrusted script. Around it, the notice is
 * where the page cannot cover it, and `frame-src` stops the page sending what a
 * visitor types to another site by navigating itself, as the app's own does.
 * So the page is not served as a document of its own.
 */

import { Hono, type Context, type MiddlewareHandler } from 'hono'
import { ARTIFACT_SANDBOX } from '@ctxlayer/shared'
import { getPublicPage } from '../db/queries/artifact-public-links'
import type { Env } from '../env'
import { readArtifactHtml } from '../storage/artifacts-r2'
import { artifactHostUrl, isArtifactHost } from '../util/artifact-host'
import { escapeHtml } from '../util/html'
import { asDocument, publicFrameHeaders, publicPageHeaders, withPageScript } from './page-policy'
import { publicLinksOn, publicPagePath } from './public-links'

type Bindings = { Bindings: Env }

export const artifactPublicRoute = new Hono<Bindings>()

// Anyone can call this, so it is limited before anything is looked up. Per address,
// and wide enough for a room of people behind one.
const limited: MiddlewareHandler<Bindings> = async (c, next) => {
  const key = c.req.header('cf-connecting-ip') ?? 'unknown'
  const allowed = (await c.env.PUBLIC_PAGE_LIMITER?.limit({ key }))?.success ?? true
  if (!allowed) return message(c, 429, 'Too many visits from your network. Try again in a minute.')
  await next()
}

const gate: MiddlewareHandler<Bindings> = async (c, next) => {
  // index.ts scopes the path to the artifact host. Checked again, as in view-route.ts.
  if (!isArtifactHost(c.req.raw, c.env)) return c.json({ error: 'not_found' }, 404)
  if (!publicLinksOn(c.env)) return gone(c)
  await next()
}

artifactPublicRoute.get('/public/:id', gate, limited, async (c) => {
  const page = await getPublicPage(c.env, c.req.param('id'))
  if (!page) return gone(c)
  return frame(
    c,
    200,
    page.title,
    `<iframe src="${publicPagePath(c.req.param('id'))}/page" title="${escapeHtml(page.title)}"
       sandbox="${ARTIFACT_SANDBOX}" referrerpolicy="no-referrer"></iframe>`
  )
})

artifactPublicRoute.get('/public/:id/page', gate, limited, async (c) => {
  const id = c.req.param('id')
  const page = await getPublicPage(c.env, id)
  if (!page) return gone(c)
  // Opened by itself it would have no notice, and could navigate away.
  if (c.req.header('sec-fetch-dest') === 'document') return c.redirect(publicPagePath(id), 302)
  const html = await readArtifactHtml(c.env, page.artifact_id, page.revision_id)
  if (!html) return gone(c)
  return new Response(withPageScript(asDocument(html), { standalone: true }), {
    headers: publicPageHeaders(hostOf(c))
  })
})

const hostOf = (c: Context<Bindings>) => artifactHostUrl(c.env) ?? "'none'"

// The same for a link that never was, was removed, or whose owner has left.
const gone = (c: Context<Bindings>) => message(c, 404, 'This page is not available.')

const message = (c: Context<Bindings>, status: 404 | 429, text: string) =>
  frame(c, status, 'Page', `<p class="message">${text}</p>`)

const STYLE = `
  html,body{height:100%;margin:0}
  body{display:flex;flex-direction:column;font:13px/18px system-ui,sans-serif;color:#1a1d24;background:#fff}
  header{padding:8px 16px;border-bottom:1px solid #d9d9d6;background:#f6f5f1}
  iframe{flex:1;width:100%;border:0;min-height:0}
  .message{padding:32px 16px;margin:0;font-size:15px}
  @media (prefers-color-scheme:dark){
    body{color:#ecebe6;background:#16181d}
    header{background:#1f2228;border-color:#363a42}
    iframe{background:#fff}
  }`

function frame(
  c: Context<Bindings>,
  status: 200 | 404 | 429,
  title: string,
  body: string
): Response {
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title><style>${STYLE}</style></head><body>
<header><strong>ctxlayer</strong> · This page was made by a user. Do not enter passwords or
other personal information.</header>
${body}
</body></html>`
  return new Response(html, { status, headers: publicFrameHeaders(hostOf(c)) })
}
