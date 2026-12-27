/**
 * Handing an artifact over, ending its public link and deleting it: for its owner (artifacts.ts) and for
 * an admin (admin-artifacts.ts). Callers have checked that the actor is one of them.
 */

import { auditFromCtx } from '../audit/log'
import { queueArtifactIndexing } from '../artifacts/search-index'
import { transferArtifact } from '../db/queries/artifact-grants'
import { deletePublicLink, getPublicLink } from '../db/queries/artifact-public-links'
import { softDeleteArtifact } from '../db/queries/artifacts'
import { findById } from '../db/queries/users'
import type { Env } from '../env'
import type { ArtifactCtx } from './artifact-request'

export async function isActiveUser(env: Env, id: string): Promise<boolean> {
  return (await findById(env, id))?.status === 'active'
}

/** In the app only. No tool does this, because the previous owner cannot undo it. */
export async function handOver(
  c: ArtifactCtx,
  artifact: { id: string; created_by: string | null },
  to: string
): Promise<Response> {
  const from = artifact.created_by
  if (to === from) return c.json({ error: 'already_owner' }, 400)
  if (!(await isActiveUser(c.env, to))) return c.json({ error: 'user_not_found' }, 400)
  const actorId = c.get('user').userId
  const link = await getPublicLink(c.env, artifact.id)
  if (!(await transferArtifact(c.env, artifact.id, { from, to, actorId }))) {
    return c.json({ error: 'owner_changed' }, 409)
  }
  await auditFromCtx(c, 'artifact.transfer', artifact.id, { from, to })
  // It went with the transfer.
  if (link) await auditFromCtx(c, 'artifact.public_link_remove', artifact.id)
  return c.body(null, 204)
}

/** The address stops working for good. */
export async function removePublicLink(c: ArtifactCtx, id: string): Promise<Response> {
  if (await deletePublicLink(c.env, id)) await auditFromCtx(c, 'artifact.public_link_remove', id)
  return c.body(null, 204)
}

export async function removeArtifact(c: ArtifactCtx, id: string): Promise<Response> {
  await softDeleteArtifact(c.env, id)
  await queueArtifactIndexing(c.env, id)
  await auditFromCtx(c, 'artifact.delete', id)
  return c.body(null, 204)
}
