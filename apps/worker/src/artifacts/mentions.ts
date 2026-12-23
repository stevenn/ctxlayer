/**
 * Mentioning people in a comment. A mention gives nobody access: someone who may
 * not read the comments is not told about it until they may, and its author is
 * told so (docs/plan/Q-artifact-comments-and-data.md, phase 5).
 */

import { mentionLabel, type ArtifactMention, type UserSummary } from '@ctxlayer/shared'
import {
  listMentions,
  listUnseenMentions,
  peopleForArtifact,
  setMentions
} from '../db/queries/artifact-mentions'
import type { Env } from '../env'
import { artifactLevel, atLeast } from './artifact-access'

/**
 * Store who a comment mentions: the people named by `userIds`, and those it
 * mentioned already, as far as the text still has `@` with their name. Returns
 * whoever of them cannot read the comments.
 */
export async function saveMentions(
  env: Env,
  comment: { id: string; artifactId: string; authorId: string; text: string },
  userIds: string[]
): Promise<UserSummary[]> {
  const before = (await listMentions(env, comment.artifactId)).filter(
    (m) => m.comment_id === comment.id
  )
  if (userIds.length === 0 && before.length === 0) return []
  const labels = new Map(before.map((m) => [m.user_id, m.label]))
  const people = await peopleForArtifact(env, comment.artifactId, [
    ...new Set([...userIds, ...labels.keys()])
  ])
  const mentioned = people.flatMap((person) => {
    const known = labels.get(person.id)
    const label = [known, mentionLabel(person)].find((l) => l && comment.text.includes(`@${l}`))
    return label ? [{ person, label }] : []
  })
  await setMentions(
    env,
    comment.id,
    comment.authorId,
    mentioned.map(({ person, label }) => ({ userId: person.id, label }))
  )
  return mentioned
    .filter(
      ({ person: p }) =>
        p.status !== 'active' || !atLeast(artifactLevel(p, p.id, p.role), 'comment')
    )
    .map(({ person: { id, email, name } }) => ({ id, email, name }))
}

const SHOWN_MAX = 50

/** Unseen mentions on the artifacts whose comments the caller may read now. */
export async function unseenMentions(
  env: Env,
  userId: string,
  role: string
): Promise<ArtifactMention[]> {
  return (await listUnseenMentions(env, userId))
    .filter((m) => atLeast(artifactLevel(m, userId, role), 'comment'))
    .slice(0, SHOWN_MAX)
    .map((m) => ({
      artifactId: m.artifact_id,
      title: m.title,
      threadId: m.thread_id,
      author: m.author_id
        ? { id: m.author_id, email: m.author_email ?? '', name: m.author_name }
        : null,
      createdAt: m.created_at
    }))
}
