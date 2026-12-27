/**
 * Admin REST for artifacts: every page by title and owner, to hand one over or
 * delete it, for example when its owner has left, and to end its public link. It opens none: on the pages
 * themselves an admin is a plain member (artifacts/artifact-access.ts).
 */

import { Hono } from 'hono'
import { TransferArtifactRequest, type AdminArtifact } from '@ctxlayer/shared'
import type { Env } from '../env'
import { requireAdmin, type AuthedVariables } from '../auth/middleware'
import { requireCsrf } from '../auth/csrf'
import { publicLinksOn, toPublicLink } from '../artifacts/public-links'
import { listPublicLinks } from '../db/queries/artifact-public-links'
import { getArtifactById, listArtifactOwners } from '../db/queries/artifacts'
import { handOver, removeArtifact, removePublicLink } from './artifact-ownership'
import { notFound, parseJsonBody } from './respond'

export const adminArtifactsRoute = new Hono<{ Bindings: Env; Variables: AuthedVariables }>()
adminArtifactsRoute.use('*', requireAdmin)
adminArtifactsRoute.use('*', requireCsrf)

adminArtifactsRoute.get('/', async (c) => {
  const [rows, links] = await Promise.all([
    listArtifactOwners(c.env),
    publicLinksOn(c.env) ? listPublicLinks(c.env) : []
  ])
  const linkOf = new Map(links.map((l) => [l.artifact_id, toPublicLink(c.env, l)]))
  const body: AdminArtifact[] = rows.map((row) => ({
    id: row.id,
    title: row.title,
    updatedAt: row.updated_at,
    owner: row.created_by
      ? { id: row.created_by, email: row.created_by_email ?? '', name: row.created_by_name }
      : null,
    publicLink: linkOf.get(row.id) ?? null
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

adminArtifactsRoute.delete('/:id/public-link', async (c) => {
  const row = await getArtifactById(c.env, c.req.param('id'))
  return row ? removePublicLink(c, row.id) : notFound(c)
})

adminArtifactsRoute.delete('/:id', async (c) => {
  const row = await getArtifactById(c.env, c.req.param('id'))
  return row ? removeArtifact(c, row.id) : notFound(c)
})
