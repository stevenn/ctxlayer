/**
 * The artifact a tool call is about, and whether the caller's level allows it.
 *
 * An agent acts with the caller's own rights as a plain member, never as an
 * admin: only what they own or what is shared with them counts. Instructions
 * injected into an admin's agent therefore cannot open or expose somebody else's
 * private page. Admins do that in the app.
 */

import { artifactIdFrom, type ArtifactLevel } from '@ctxlayer/shared'
import { artifactLevel, atLeast } from '../../artifacts/artifact-access'
import { getArtifactHead, type ArtifactHead } from '../../db/queries/artifacts'
import type { Env } from '../../env'
import { artifactHostUrl } from '../../util/artifact-host'

/** Tools exist only where there is a host to serve pages from. */
export const hasArtifactHost = (env: Env) => artifactHostUrl(env) !== null

const TOO_LOW: Partial<Record<ArtifactLevel, string>> = {
  comment:
    'This user can open this artifact, but reading or writing comments needs comment access. They can ask its owner for it.',
  edit: 'This user can open this artifact but not change it. They can ask its owner for edit access, or publish a new one.',
  owner: 'Only its owner can change who can open this artifact.'
}

export async function findArtifact(
  env: Env,
  userId: string,
  ref: string,
  needed: ArtifactLevel
): Promise<{ row: ArtifactHead; level: ArtifactLevel } | { error: string }> {
  const row = await getArtifactHead(env, artifactIdFrom(ref), userId)
  const level = row && artifactLevel(row, userId, 'user')
  if (!row || !level) return { error: `artifact not found: ${ref}` }
  return atLeast(level, needed) ? { row, level } : { error: TOO_LOW[needed] ?? 'Not allowed.' }
}
