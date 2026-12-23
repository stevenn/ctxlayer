/**
 * On the artifact host: `GET /_artifact/view/<token>` is the page as the viewer
 * shows it, `GET /_artifact/source/<token>` the stored file, for an agent to edit.
 *
 * No session here, so the signed token is the whole authorization (view-token.ts,
 * source-token.ts); it was issued after a read check. The artifact row is read again
 * so that a deletion takes effect at once.
 */

import { Hono, type Context } from 'hono'
import type { Env } from '../env'
import { getArtifactById, hasStoredArtifactRevision } from '../db/queries/artifacts'
import { readArtifactHtml } from '../storage/artifacts-r2'
import { isArtifactHost } from '../util/artifact-host'
import { artifactPageHeaders, asDocument, withPageScript } from './page-policy'
import { verifySourceToken } from './source-token'
import { verifyViewToken } from './view-token'

export const artifactViewRoute = new Hono<{ Bindings: Env }>()

artifactViewRoute.get('/view/:token', (c) =>
  serve(c, verifyViewToken, (html) => withPageScript(asDocument(html)))
)

artifactViewRoute.get('/source/:token', async (c) => {
  const res = await serve(c, verifySourceToken, (html) => html)
  if (res.ok) res.headers.set('content-disposition', 'attachment; filename="artifact.html"')
  return res
})

async function serve(
  c: Context<{ Bindings: Env }, '/:token'>,
  verify: typeof verifyViewToken,
  present: (html: Uint8Array) => Uint8Array
): Promise<Response> {
  // index.ts already scopes this path to the artifact host. Checked again
  // because serving it anywhere else would run the page next to the session.
  if (!isArtifactHost(c.req.raw, c.env)) return c.json({ error: 'not_found' }, 404)

  const ref = await verify(c.req.param('token'), c.env.SESSION_COOKIE_SECRET)
  if (!ref)
    return message(c, 403, 'This link has expired. Reload the page to open the artifact again.')

  const { artifactId, revisionId } = ref
  const live =
    (await getArtifactById(c.env, artifactId)) !== null &&
    (await hasStoredArtifactRevision(c.env, artifactId, revisionId))
  const html = live ? await readArtifactHtml(c.env, artifactId, revisionId) : null
  if (!html) return message(c, 404, 'This artifact is no longer available.')

  return new Response(present(html), {
    headers: artifactPageHeaders(c.env.PUBLIC_BASE_URL)
  })
}

function message(c: Context<{ Bindings: Env }>, status: 403 | 404, text: string): Response {
  return new Response(`<!doctype html><title>Artifact</title><p>${text}</p>`, {
    status,
    headers: artifactPageHeaders(c.env.PUBLIC_BASE_URL)
  })
}
