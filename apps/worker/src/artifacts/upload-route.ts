/**
 * `PUT /_artifact/upload/<token>` on the artifact host: the HTML file, sent by
 * an agent's shell so that the model need not repeat the page.
 *
 * The token (upload-token.ts) was issued by `publish_artifact` to someone who may
 * edit the artifact. Account and level are checked again, because it lives 10
 * minutes.
 */

import { Hono } from 'hono'
import { ARTIFACT_MAX_BYTES } from '@ctxlayer/shared'
import { getArtifactHead } from '../db/queries/artifacts'
import { findById } from '../db/queries/users'
import { isUniqueViolation } from '../db/queries/util'
import type { Env } from '../env'
import { isArtifactHost } from '../util/artifact-host'
import { readBodyCapped } from '../util/read-capped'
import { artifactLevel, atLeast } from './artifact-access'
import { localFilesWarning } from './local-files'
import { artifactUrl, publishVersion, SHOW_URL_NOTE } from './publish'
import { storageWarning } from './storage-use'
import { verifyUploadToken } from './upload-token'

export const artifactUploadRoute = new Hono<{ Bindings: Env }>()

artifactUploadRoute.put('/upload/:token', async (c) => {
  if (!isArtifactHost(c.req.raw, c.env)) return c.json({ error: 'not_found' }, 404)
  const fail = (status: 400 | 403 | 404 | 409 | 413, error: string, message: string) =>
    c.json({ error, message }, status)

  const ref = await verifyUploadToken(c.req.param('token'), c.env.SESSION_COOKIE_SECRET)
  if (!ref) {
    return fail(403, 'link_expired', 'This upload link has expired. Call publish_artifact again.')
  }
  const [user, artifact] = await Promise.all([
    findById(c.env, ref.userId),
    getArtifactHead(c.env, ref.artifactId, ref.userId)
  ])
  if (user?.status !== 'active') return fail(403, 'forbidden', 'This account is not active.')
  // As a plain member, also for an admin: an agent holds this link.
  if (!artifact || !atLeast(artifactLevel(artifact, ref.userId, 'user'), 'edit')) {
    return fail(404, 'not_found', 'This artifact no longer exists.')
  }

  const bytes = await readBodyCapped(c.req.raw, ARTIFACT_MAX_BYTES)
  if (!bytes) {
    return fail(413, 'too_large', `The page is over ${ARTIFACT_MAX_BYTES / 1024 / 1024} MB.`)
  }
  if (bytes.byteLength === 0) return fail(400, 'empty_file', 'The file is empty.')

  try {
    await publishVersion(c.env, artifact, {
      userId: ref.userId,
      revisionId: ref.revisionId,
      bytes
    })
  } catch (err) {
    // The version's primary key comes from the token, so a second use lands here.
    if (!isUniqueViolation(err)) throw err
    return fail(409, 'link_used', 'This upload link was already used. Call publish_artifact again.')
  }
  return c.json(
    {
      status: 'published',
      url: artifactUrl(c.env, artifact.id),
      visibility: artifact.visibility,
      ...(await localFilesWarning(bytes)),
      ...(await storageWarning(bytes)),
      note: SHOW_URL_NOTE
    },
    201
  )
})
