/**
 * The public link of an artifact, for its owner: make it, choose the version it
 * shows, remove it. Mounted by artifacts.ts, behind its session and CSRF checks.
 * There is no MCP tool for this on purpose: see artifacts/public-links.ts.
 */

import { Hono } from 'hono'
import { SetArtifactPublicLinkRequest } from '@ctxlayer/shared'
import { publicLinksOn, toPublicLink } from '../artifacts/public-links'
import { auditFromCtx } from '../audit/log'
import type { AuthedVariables } from '../auth/middleware'
import { getPublicLink, putPublicLink } from '../db/queries/artifact-public-links'
import type { Env } from '../env'
import { removePublicLink } from './artifact-ownership'
import { loadArtifact } from './artifact-request'
import { notFound, parseJsonBody } from './respond'

export const artifactPublicLinkRoute = new Hono<{ Bindings: Env; Variables: AuthedVariables }>()

// The version is the one the owner was looking at, not whatever is current by now.
artifactPublicLinkRoute.put('/:id/public-link', async (c) => {
  if (!publicLinksOn(c.env)) return notFound(c)
  const row = await loadArtifact(c, 'owner')
  if (row instanceof Response) return row
  const parsed = await parseJsonBody(c, SetArtifactPublicLinkRequest)
  if (!parsed.ok) return parsed.res
  const { revisionId } = parsed.data
  const before = await getPublicLink(c.env, row.id)
  const ownerId = c.get('user').userId
  const link = await putPublicLink(c.env, { artifactId: row.id, revisionId, ownerId })
  if (!link) return c.json({ error: 'revision_not_found' }, 404)
  const action = before ? 'artifact.public_link_update' : 'artifact.public_link_create'
  await auditFromCtx(c, action, row.id, { revisionId })
  return c.json(toPublicLink(c.env, link))
})

// Also where public links are off, so that one cannot come back with the setting.
artifactPublicLinkRoute.delete('/:id/public-link', async (c) => {
  const row = await loadArtifact(c, 'owner')
  return row instanceof Response ? row : removePublicLink(c, row.id)
})
