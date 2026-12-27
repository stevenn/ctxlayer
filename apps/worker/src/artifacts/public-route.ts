/**
 * On the artifact host, for anyone: `GET /_artifact/public/<id>` is an empty page of
 * our own, filled by `GET /_artifact/public/<id>/page`, the artifact, in a frame.
 *
 * Visitors see only the artifact. The frame is there because it is untrusted script:
 * `frame-src` stops it sending what a visitor types to another site by navigating
 * itself, as the app's own does. So do not serve it as a document of its own.
 */

import { Hono, type Context, type MiddlewareHandler } from 'hono'
import { ARTIFACT_SANDBOX } from '@ctxlayer/shared'
import { getPublicPage } from '../db/queries/artifact-public-links'
import type { Env } from '../env'
import { readArtifactHtml } from '../storage/artifacts-r2'
import { artifactHostUrl, isArtifactHost } from '../util/artifact-host'
import { escapeHtml } from '../util/html'
import { homeScreenIcon, homeScreenManifest, homeScreenTags } from './home-screen'
import {
  asDocument,
  NOT_INDEXED,
  publicFrameHeaders,
  publicPageHeaders,
  withPageScript
} from './page-policy'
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

// Before `/public/:id`, which it would match too. The same bytes for everyone.
artifactPublicRoute.get('/public/icon.png', gate, (c) =>
  c.body(homeScreenIcon(), 200, {
    'content-type': 'image/png',
    'cache-control': 'public, max-age=86400',
    'x-content-type-options': 'nosniff',
    ...NOT_INDEXED
  })
)

artifactPublicRoute.get('/public/:id', gate, limited, async (c) => {
  const page = await getPublicPage(c.env, c.req.param('id'))
  if (!page) return gone(c)
  return frame(
    c,
    200,
    page.title,
    `${TOP_EDGE}<iframe src="${publicPagePath(c.req.param('id'))}/page" title="${escapeHtml(page.title)}"
       sandbox="${ARTIFACT_SANDBOX}" referrerpolicy="no-referrer"></iframe>`,
    homeScreenTags(publicPagePath(c.req.param('id')), page.title)
  )
})

artifactPublicRoute.get('/public/:id/manifest.webmanifest', gate, limited, async (c) => {
  const id = c.req.param('id')
  const page = await getPublicPage(c.env, id)
  if (!page) return gone(c)
  return c.body(JSON.stringify(homeScreenManifest(publicPagePath(id), page.title)), 200, {
    'content-type': 'application/manifest+json',
    'cache-control': 'private, no-store',
    'x-content-type-options': 'nosniff',
    ...NOT_INDEXED
  })
})

artifactPublicRoute.get('/public/:id/page', gate, limited, async (c) => {
  const id = c.req.param('id')
  const page = await getPublicPage(c.env, id)
  if (!page) return gone(c)
  // Opened by itself it could navigate away.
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

// From the home screen, iOS blurs the top of the page unless it finds something fixed
// there, full width and over 10px high. It then fills the strip behind the clock with
// that background colour. Clipped to text it does not have, this one paints nothing.
const TOP_EDGE = '<div class="top-edge" aria-hidden="true"></div>'

const STYLE = `
  html,body{height:100%;margin:0}
  body{font:15px/22px system-ui,sans-serif;color:#1a1d24;background:#fff}
  iframe{display:block;width:100%;height:100%;border:0;background:#fff}
  .top-edge{position:fixed;top:0;left:0;right:0;height:12px;z-index:1;pointer-events:none;
    background-color:#fff;-webkit-background-clip:text;background-clip:text}
  .message{padding:32px 16px;margin:0}
  @media (prefers-color-scheme:dark){
    body{color:#ecebe6;background:#16181d}
    .top-edge{background-color:#16181d}
  }`

function frame(
  c: Context<Bindings>,
  status: 200 | 404 | 429,
  title: string,
  body: string,
  head = ''
): Response {
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title><style>${STYLE}</style>${head}</head><body>
${body}
</body></html>`
  return new Response(html, { status, headers: publicFrameHeaders(hostOf(c)) })
}
