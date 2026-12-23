/** What the routes under /api/artifacts share: the access gate and the actor. */

import type { Context } from 'hono'
import type { ArtifactLevel } from '@ctxlayer/shared'
import { artifactLevel, atLeast } from '../artifacts/artifact-access'
import type { ReadableArtifact } from '../artifacts/artifact-lookup'
import type { AuthedVariables } from '../auth/middleware'
import { getArtifactById } from '../db/queries/artifacts'
import type { Env } from '../env'
import { notFound } from './respond'

export type ArtifactCtx = Context<{ Bindings: Env; Variables: AuthedVariables }>

/**
 * The artifact, for a caller with at least this level. Without any level the
 * answer is the 404 of a missing one; with a lower one it is 403.
 */
export async function loadArtifact(
  c: ArtifactCtx,
  needed: ArtifactLevel
): Promise<ReadableArtifact | Response> {
  const { userId, role } = c.get('user')
  const row = await getArtifactById(c.env, c.req.param('id') ?? '', userId)
  const level = row && artifactLevel(row, userId, role)
  if (!row || !level) return notFound(c)
  return atLeast(level, needed) ? { ...row, level } : c.json({ error: 'forbidden' }, 403)
}

/**
 * The artifact, with the level the caller has as a plain member. For what a hosted
 * page can reach: an admin who opens a page must not lend its script their rights.
 */
export async function loadArtifactAsMember(c: ArtifactCtx): Promise<ReadableArtifact | Response> {
  const { userId } = c.get('user')
  const row = await getArtifactById(c.env, c.req.param('id') ?? '', userId)
  const level = row && artifactLevel(row, userId, 'user')
  return row && level ? { ...row, level } : notFound(c)
}

export const inApp = (c: ArtifactCtx) => ({
  actorId: c.get('user').userId,
  via: 'app' as const
})
