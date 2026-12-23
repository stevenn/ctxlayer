/**
 * Artifacts together with the caller's level on them. The lists go through here,
 * so that they and the single reads get their answer from the same function.
 */

import type { ArtifactLevel } from '@ctxlayer/shared'
import { listArtifactCandidates, type ArtifactRow } from '../db/queries/artifacts'
import type { Env } from '../env'
import { artifactLevel } from './artifact-access'

export type ReadableArtifact = ArtifactRow & { level: ArtifactLevel }

/** Everything the caller can open, newest first. */
export async function listReadableArtifacts(
  env: Env,
  userId: string,
  role: string
): Promise<ReadableArtifact[]> {
  return (await listArtifactCandidates(env, userId, role)).flatMap((row) => {
    const level = artifactLevel(row, userId, role)
    return level ? [{ ...row, level }] : []
  })
}
