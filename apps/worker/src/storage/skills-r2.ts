/**
 * R2 layout for skill bodies. Same machinery as docs-r2.ts (see
 * revision-store.ts), instantiated under the `skills/` prefix; reuses
 * DOCS_BUCKET.
 *
 *   skills/{skillId}/snapshot.json           -- always reflects current_rev
 *   skills/{skillId}/revisions/{revId}.json  -- immutable per-save copies
 *   skills/{skillId}/published.json          -- what agents and readers get
 *   skills/{skillId}/pending.json            -- candidate awaiting review
 *
 * The snapshot is the author's WORKING copy. Publishing copies it to
 * `published.json`; nothing on an agent-facing path reads the snapshot of a
 * skill that has a published copy (see `readPublishedBody`).
 *
 * Body shape is the same BlockNote block tree as docs (DocContent from
 * @ctxlayer/shared, re-exported there as SkillContent).
 */

import type { DocContent } from '@ctxlayer/shared'
import type { Env } from '../env'
import { makeRevisionStore } from './revision-store'

export type { PutResult } from './revision-store'

const store = makeRevisionStore('skills')

export const writeRevisionAndSnapshot = store.writeRevisionAndSnapshot
export const contentDigest = store.contentDigest
export const readSnapshot = store.readSnapshot
export const deleteRevisionObjects = store.deleteRevisionObjects
export const readRevision = store.readRevision
export const restoreFromRevision = store.restoreFromRevision

export const writePublished = (env: Env, id: string, content: DocContent) =>
  store.writeSidecar(env, id, 'published', content)
export const writePending = (env: Env, id: string, content: DocContent) =>
  store.writeSidecar(env, id, 'pending', content)
export const readPending = (env: Env, id: string) => store.readSidecar(env, id, 'pending')
export const deletePending = (env: Env, id: string) => store.deleteSidecar(env, id, 'pending')

/**
 * The body a PUBLISHED skill serves to agents and non-authors. Strict once a
 * published copy exists: a missing object reads as empty rather than falling
 * back to the working copy, which may hold unpublished or unreviewed edits.
 * `published_at` NULL means the skill was published before the published
 * copy existed (migration 0043) and still serves its snapshot.
 */
export function readPublishedBody(
  env: Env,
  row: { id: string; published_at: number | null }
): Promise<DocContent | null> {
  return row.published_at == null
    ? store.readSnapshot(env, row.id)
    : store.readSidecar(env, row.id, 'published')
}
