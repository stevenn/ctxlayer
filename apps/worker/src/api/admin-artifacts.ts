/**
 * Admin REST for artifacts: every page by title and owner, to hand one over or
 * delete it, for example when its owner has left. It opens none: on the pages
 * themselves an admin is a plain member (artifacts/artifact-access.ts).
 */

import { Hono } from 'hono'
import { TransferArtifactRequest, type AdminArtifact } from '@ctxlayer/shared'
import type { Env } from '../env'
import { requireAdmin, type AuthedVariables } from '../auth/middleware'
import { requireCsrf } from '../auth/csrf'
import { getArtifactById, listArtifactOwners } from '../db/queries/artifacts'
import { handOver, removeArtifact } from './artifact-ownership'
import { notFound, parseJsonBody } from './respond'

export const adminArtifactsRoute = new Hono<{ Bindings: Env; Variables: AuthedVariables }>()
adminArtifactsRoute.use('*', requireAdmin)
adminArtifactsRoute.use('*', requireCsrf)

adminArtifactsRoute.get('/', async (c) => {
  const body: AdminArtifact[] = (await listArtifactOwners(c.env)).map((row) => ({
    id: row.id,
    title: row.title,
    updatedAt: row.updated_at,
    owner: row.created_by
      ? { id: row.created_by, email: row.created_by_email ?? '', name: row.created_by_name }
      : null
  }))
  return c.json(body)
})

adminArtifactsRoute.post('/:id/transfer', async (c) => {
  const row = await getArtifactById(c.env, c.req.param('id'))
  if (!row) return notFound(c)
  const parsed = await parseJsonBody(c, TransferArtifactRequest)
  if (!parsed.ok) return parsed.res
  return handOver(c, row, parsed.data.userId)
})

adminArtifactsRoute.delete('/:id', async (c) => {
  const row = await getArtifactById(c.env, c.req.param('id'))
  return row ? removeArtifact(c, row.id) : notFound(c)
})
