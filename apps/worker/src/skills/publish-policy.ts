/**
 * The org's skill publish policy (`SKILL_PUBLISH_POLICY`) and the two
 * questions every surface asks of it. A published skill lands in every
 * user's agent context, so `review` puts an admin between a non-admin
 * author and the org.
 */

import type { Env } from '../env'

export type PublishPolicy = 'open' | 'review'

export function parsePublishPolicy(env: Pick<Env, 'SKILL_PUBLISH_POLICY'>): PublishPolicy {
  return (env.SKILL_PUBLISH_POLICY ?? '').trim().toLowerCase() === 'review' ? 'review' : 'open'
}

/** Would this caller's publish file a request rather than go live? */
export function publishNeedsReview(env: Pick<Env, 'SKILL_PUBLISH_POLICY'>, role: string): boolean {
  return parsePublishPolicy(env) === 'review' && role !== 'admin'
}

/**
 * May this caller NOT change title / description / trigger hints right now?
 * Those are served live (they are not part of the staged body), and the
 * description is what every agent's skill list shows — so under the review
 * policy they are frozen for a non-admin while the skill is live or a
 * request is pending. Otherwise an approval could be edited after the fact.
 */
export function metadataLocked(
  env: Pick<Env, 'SKILL_PUBLISH_POLICY'>,
  row: { status: string; visibility: string; review_state: string },
  role: string
): boolean {
  if (!publishNeedsReview(env, role)) return false
  const live = row.status === 'published' && row.visibility === 'org'
  return live || row.review_state === 'pending'
}
