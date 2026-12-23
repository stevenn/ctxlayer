/**
 * The shared data of an artifact, mounted under /api/artifacts/:id/data. The first
 * two routes are what a hosted page reaches through the viewer, so they use the
 * person's level as a plain member, also for an admin. The others are the owner's.
 */

import { Hono } from 'hono'
import {
  ChangeArtifactDataRequest,
  SetArtifactDataAccessRequest,
  type ArtifactDataError
} from '@ctxlayer/shared'
import {
  changeData,
  clearData,
  DATA_ERRORS,
  dataVersion,
  openData,
  readData
} from '../artifacts/data'
import type { AuthedVariables } from '../auth/middleware'
import type { Env } from '../env'
import { inApp, loadArtifact, loadArtifactAsMember } from './artifact-request'
import { parseJsonBody } from './respond'

export const artifactDataRoute = new Hono<{ Bindings: Env; Variables: AuthedVariables }>()

// `?version=` is what the caller has. 204 when that is still right.
artifactDataRoute.get('/:id/data', async (c) => {
  const row = await loadArtifactAsMember(c)
  if (row instanceof Response) return row
  c.header('cache-control', 'no-store')
  if (c.req.query('version') === dataVersion(row, row.level)) return c.body(null, 204)
  return c.json(await readData(c.env, row, row.level, c.get('user').userId))
})

const STATUS = { not_allowed: 403, too_large: 400, full: 400, rate_limited: 429 } as const

artifactDataRoute.put('/:id/data', async (c) => {
  const row = await loadArtifactAsMember(c)
  if (row instanceof Response) return row
  const parsed = await parseJsonBody(c, ChangeArtifactDataRequest)
  if (!parsed.ok) return parsed.res
  const done = await changeData(c.env, row, row.level, [parsed.data], inApp(c))
  const error: ArtifactDataError | null =
    'error' in done ? done.error : done.unsaved.length ? 'full' : null
  if (error) return c.json({ error, message: DATA_ERRORS[error] }, STATUS[error])
  return c.body(null, 204)
})

artifactDataRoute.delete('/:id/data', async (c) => {
  const row = await loadArtifact(c, 'owner')
  if (row instanceof Response) return row
  await clearData(c.env, row.id, inApp(c))
  return c.body(null, 204)
})

artifactDataRoute.put('/:id/data/access', async (c) => {
  const row = await loadArtifact(c, 'owner')
  if (row instanceof Response) return row
  const parsed = await parseJsonBody(c, SetArtifactDataAccessRequest)
  if (!parsed.ok) return parsed.res
  await openData(c.env, row.id, parsed.data.open, inApp(c))
  return c.body(null, 204)
})
