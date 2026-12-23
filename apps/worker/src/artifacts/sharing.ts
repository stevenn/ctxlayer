/**
 * Changing who can open an artifact, shared by the REST routes and the
 * `share_artifact` tool: apply what differs, keep the search index in step, and
 * audit each change once. Callers have checked that the actor may share it.
 */

import type { ArtifactVisibility } from '@ctxlayer/shared'
import { audit } from '../audit/log'
import {
  applyArtifactSharing,
  listArtifactGrants,
  type GrantChange
} from '../db/queries/artifact-grants'
import { notifyOfShare } from '../db/queries/notifications'
import type { Env } from '../env'
import { queueEmails } from '../notifications/email'
import { queueArtifactIndexing } from './search-index'

export async function changeArtifactSharing(
  env: Env,
  artifact: { id: string; visibility: ArtifactVisibility },
  change: {
    visibility?: ArtifactVisibility
    grants?: GrantChange[]
    /** Do not tell the people: they hear of the page in another way. */
    silent?: boolean
  },
  by: { actorId: string; via: 'app' | 'agent' }
): Promise<void> {
  const { id } = artifact
  const visibility = change.visibility === artifact.visibility ? undefined : change.visibility
  const before = new Map(
    change.grants?.length
      ? (await listArtifactGrants(env, id)).map((g) => [`${g.kind}:${g.id}`, g.level])
      : []
  )
  const levelBefore = (g: GrantChange) => before.get(`${g.kind}:${g.id}`) ?? null
  const grants = (change.grants ?? []).filter((g) => g.level !== levelBefore(g))
  if (!visibility && grants.length === 0) return

  await applyArtifactSharing(env, id, { visibility, grants, grantedBy: by.actorId })
  // Grants are not in the index: only organization-wide pages are.
  if (visibility) await queueArtifactIndexing(env, id)

  const newPeople = grants.filter((g) => g.kind === 'user' && g.level && !levelBefore(g))
  if (newPeople.length > 0 && !change.silent) {
    const ids = newPeople.map((g) => g.id)
    await queueEmails(env, await notifyOfShare(env, id, by.actorId, ids))
  }

  const log = (action: string, meta: Record<string, unknown> = {}) =>
    audit(env, { actorId: by.actorId, action, target: id, meta: { via: by.via, ...meta } })
  if (visibility) await log(visibility === 'org' ? 'artifact.share' : 'artifact.unshare')
  for (const g of grants) {
    const who = g.kind === 'team' ? { teamId: g.id } : { userId: g.id }
    if (g.level === null) await log('artifact.revoke', { ...who, from: levelBefore(g) })
    else await log('artifact.grant', { ...who, level: g.level, from: levelBefore(g) })
  }
}
