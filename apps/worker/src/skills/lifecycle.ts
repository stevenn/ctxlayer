/**
 * A skill's publish lifecycle: the ONLY way `status` / `visibility` /
 * the published copy / the review request change. Shared by the REST
 * surface (api/skill-publishing.ts); callers have already checked that the
 * actor may write the skill (or, for `decideReview`, is an admin).
 *
 * Three copies of a body exist (storage/skills-r2.ts):
 *   snapshot   the author's working copy — every save lands here
 *   pending    the candidate filed for review
 *   published  what agents and readers are served
 * Publishing copies snapshot → published (or → pending under the review
 * policy); approving copies pending → published. So an autosave, an
 * agent's save_draft_skill, or an edit made after a review request can
 * never change what the org sees.
 */

import type { SkillLifecycleAction, SkillPublishIssue } from '@ctxlayer/shared'
import type { Env } from '../env'
import type { SkillWithUsersRow } from '../db/queries/skills'
import {
  clearSkillReview,
  markSkillNotLive,
  markSkillPublished,
  markSkillReviewPending,
  markSkillReviewRejected,
  pinSkillPublished
} from '../db/queries/skill-lifecycle'
import {
  deletePending,
  readPending,
  readSnapshot,
  writePending,
  writePublished
} from '../storage/skills-r2'
import { audit } from '../audit/log'
import { prepublishIssues } from './prepublish'
import { publishNeedsReview } from './publish-policy'

export interface LifecycleActor {
  userId: string
  role: string
}

export type LifecycleOutcome =
  | { kind: 'ok'; outcome: 'published' | 'pending' | 'draft' | 'archived'; warnings: SkillPublishIssue[] }
  | { kind: 'blocked'; issues: SkillPublishIssue[] }
  /** The action does not apply to the skill's current state. */
  | { kind: 'conflict'; reason: string }

const isLive = (row: Pick<SkillWithUsersRow, 'status' | 'visibility'>) =>
  row.status === 'published' && row.visibility === 'org'

export async function applyLifecycleAction(
  env: Env,
  row: SkillWithUsersRow,
  actor: LifecycleActor,
  action: SkillLifecycleAction
): Promise<LifecycleOutcome> {
  switch (action) {
    case 'publish':
      return publish(env, row, actor)
    case 'unpublish':
      if (row.status === 'archived') return { kind: 'conflict', reason: 'archived' }
      await retire(env, row, actor, 'draft', 'skill.unpublish')
      return { kind: 'ok', outcome: 'draft', warnings: [] }
    case 'archive':
      await retire(env, row, actor, 'archived', 'skill.archive')
      return { kind: 'ok', outcome: 'archived', warnings: [] }
    case 'restore':
      if (row.status !== 'archived') return { kind: 'conflict', reason: 'not_archived' }
      await retire(env, row, actor, 'draft', 'skill.unarchive')
      return { kind: 'ok', outcome: 'draft', warnings: [] }
    case 'withdraw':
      if (row.review_state === '') return { kind: 'conflict', reason: 'no_review' }
      await clearSkillReview(env, row.id)
      await deletePending(env, row.id)
      await audit(env, { actorId: actor.userId, action: 'skill.review_withdraw', target: row.id })
      return { kind: 'ok', outcome: isLive(row) ? 'published' : 'draft', warnings: [] }
  }
}

async function publish(
  env: Env,
  row: SkillWithUsersRow,
  actor: LifecycleActor
): Promise<LifecycleOutcome> {
  if (row.status === 'archived') return { kind: 'conflict', reason: 'archived' }
  const content = await readSnapshot(env, row.id)
  const issues = await prepublishIssues(env, row, content, actor)
  if (!content || issues.some((i) => i.severity === 'error')) {
    return { kind: 'blocked', issues: issues.filter((i) => i.severity === 'error') }
  }

  if (publishNeedsReview(env, actor.role)) {
    const hash = await writePending(env, row.id, content)
    await markSkillReviewPending(env, row.id, hash)
    await audit(env, { actorId: actor.userId, action: 'skill.review_request', target: row.id })
    return { kind: 'ok', outcome: 'pending', warnings: issues }
  }

  // Copy first, stamp second: a crash in between leaves the old hash, which
  // only shows as "unpublished changes" and is fixed by publishing again.
  const hash = await writePublished(env, row.id, content)
  await markSkillPublished(env, row.id, hash)
  await deletePending(env, row.id)
  await audit(env, {
    actorId: actor.userId,
    action: 'skill.publish',
    target: row.id,
    meta: { update: isLive(row), ...(row.created_by !== actor.userId ? { adminEdit: true } : {}) }
  })
  return { kind: 'ok', outcome: 'published', warnings: issues }
}

async function retire(
  env: Env,
  row: SkillWithUsersRow,
  actor: LifecycleActor,
  status: 'draft' | 'archived',
  action: string
): Promise<void> {
  await markSkillNotLive(env, row.id, status)
  await deletePending(env, row.id)
  await audit(env, { actorId: actor.userId, action, target: row.id })
}

export type ReviewOutcome = { kind: 'ok' } | { kind: 'conflict'; reason: string }

/** An admin's verdict on a pending publish request. */
export async function decideReview(
  env: Env,
  row: SkillWithUsersRow,
  actor: LifecycleActor,
  decision: 'approve' | 'reject',
  note: string
): Promise<ReviewOutcome> {
  if (row.review_state !== 'pending') return { kind: 'conflict', reason: 'no_pending_review' }
  if (decision === 'reject') {
    await markSkillReviewRejected(env, row.id, note)
    await deletePending(env, row.id)
    await audit(env, { actorId: actor.userId, action: 'skill.review_reject', target: row.id })
    return { kind: 'ok' }
  }
  // Promote the candidate the admin was shown — never the working copy,
  // which the author may have kept editing since the request.
  const candidate = await readPending(env, row.id)
  if (!candidate) return { kind: 'conflict', reason: 'candidate_missing' }
  const hash = await writePublished(env, row.id, candidate)
  await markSkillPublished(env, row.id, hash)
  await deletePending(env, row.id)
  await audit(env, { actorId: actor.userId, action: 'skill.review_approve', target: row.id })
  return { kind: 'ok' }
}

/**
 * Call before ANY write to a skill's working copy. A skill published before
 * the published copy existed (migration 0043) still serves its snapshot;
 * this freezes that snapshot as the published copy first, so the write that
 * follows becomes an unpublished change instead of going live.
 */
export async function pinPublishedBeforeWrite(
  env: Env,
  row: Pick<SkillWithUsersRow, 'id' | 'status' | 'published_at'>
): Promise<void> {
  if (row.status !== 'published' || row.published_at != null) return
  const live = (await readSnapshot(env, row.id)) ?? { blocks: [] }
  const hash = await writePublished(env, row.id, live)
  await pinSkillPublished(env, row.id, hash)
}
