/**
 * D1 state transitions for a skill's publish lifecycle and review gate
 * (columns from migrations 0011 / 0031 / 0043). The only writers of
 * `status`, `visibility`, `published_*` and `review_*` — orchestration,
 * R2 copies and audit live in skills/lifecycle.ts.
 *
 * The API only ever produces three (status, visibility) pairs:
 *   draft + private      — the author's working draft
 *   published + org      — live to the org
 *   archived + private   — retired
 * Older rows may hold other pairs (org+draft, private+published); the read
 * gate treats them as not live, and the next transition normalises them.
 */

import type { Env } from '../../env'

const now = () => Math.floor(Date.now() / 1000)

/** Go live with the copy whose hash is `hash`; settles any review request. */
export async function markSkillPublished(env: Env, id: string, hash: string): Promise<void> {
  const t = now()
  await env.DB.prepare(
    `UPDATE skills
        SET status = 'published', visibility = 'org',
            published_hash = ?1, published_at = ?2,
            review_state = '', review_hash = NULL, review_requested_at = NULL, review_note = '',
            updated_at = ?2
      WHERE id = ?3 AND deleted_at IS NULL`
  )
    .bind(hash, t, id)
    .run()
}

/**
 * Stamp the published copy of a skill that was published before the copy
 * existed. No-op once stamped, so it is safe to call before every content
 * write. Does not bump `updated_at` (nothing the author did changed).
 */
export async function pinSkillPublished(env: Env, id: string, hash: string): Promise<void> {
  await env.DB.prepare(
    `UPDATE skills SET published_hash = ?1, published_at = ?2
      WHERE id = ?3 AND published_at IS NULL AND status = 'published'`
  )
    .bind(hash, now(), id)
    .run()
}

/** File a publish request for the candidate whose hash is `hash`. */
export async function markSkillReviewPending(env: Env, id: string, hash: string): Promise<void> {
  const t = now()
  await env.DB.prepare(
    `UPDATE skills
        SET review_state = 'pending', review_hash = ?1, review_requested_at = ?2,
            review_note = '', updated_at = ?2
      WHERE id = ?3 AND deleted_at IS NULL`
  )
    .bind(hash, t, id)
    .run()
}

/** Drop a pending request or a rejection notice; publish state is untouched. */
export async function clearSkillReview(env: Env, id: string): Promise<void> {
  await env.DB.prepare(
    `UPDATE skills
        SET review_state = '', review_hash = NULL, review_requested_at = NULL, review_note = '',
            updated_at = ?1
      WHERE id = ?2 AND deleted_at IS NULL`
  )
    .bind(now(), id)
    .run()
}

export async function markSkillReviewRejected(env: Env, id: string, note: string): Promise<void> {
  await env.DB.prepare(
    `UPDATE skills
        SET review_state = 'rejected', review_hash = NULL, review_note = ?1, updated_at = ?2
      WHERE id = ?3 AND deleted_at IS NULL`
  )
    .bind(note, now(), id)
    .run()
}

/**
 * Take a skill out of the org's view: back to a private draft, or retired.
 * Clears any review request. The published copy and its hash stay, so a
 * later publish has something to diff against in review.
 */
export async function markSkillNotLive(
  env: Env,
  id: string,
  status: 'draft' | 'archived'
): Promise<void> {
  await env.DB.prepare(
    `UPDATE skills
        SET status = ?1, visibility = 'private',
            review_state = '', review_hash = NULL, review_requested_at = NULL, review_note = '',
            updated_at = ?2
      WHERE id = ?3 AND deleted_at IS NULL`
  )
    .bind(status, now(), id)
    .run()
}
