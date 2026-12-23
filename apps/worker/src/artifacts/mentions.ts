/**
 * Mentioning people in a comment. Whoever may not read the comments yet gets
 * comment access by it, whoever wrote the comment
 * (docs/plan/Q-artifact-comments-and-data.md, phase 5).
 */

import {
  mentionLabel,
  type ArtifactMention,
  type SavedArtifactComment,
  type UserSummary
} from '@ctxlayer/shared'
import {
  listMentions,
  listUnseenMentions,
  peopleForArtifact,
  setMentions,
  type MentionablePerson
} from '../db/queries/artifact-mentions'
import type { Env } from '../env'
import { artifactLevel, atLeast } from './artifact-access'
import { changeArtifactSharing } from './sharing'

/**
 * Store who a comment mentions: the people named by `userIds`, and those it
 * mentioned already, as far as the text still has `@` with their name. Gives the
 * new ones access, not the others: the owner may have taken theirs away since.
 */
export async function saveMentions(
  env: Env,
  comment: { id: string; artifactId: string; text: string },
  userIds: string[],
  by: { actorId: string; via: 'app' | 'agent' }
): Promise<SavedArtifactComment> {
  const before = (await listMentions(env, comment.artifactId)).filter(
    (m) => m.comment_id === comment.id
  )
  if (userIds.length === 0 && before.length === 0) return { added: [], cannotRead: [] }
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
    by.actorId,
    mentioned.map(({ person, label }) => ({ userId: person.id, label }))
  )
  const without = mentioned
    .map(({ person }) => person)
    .filter((p) => p.status !== 'active' || !atLeast(artifactLevel(p, p.id), 'comment'))
  const isAdded = (p: MentionablePerson) => p.status === 'active' && !labels.has(p.id)
  const added = without.filter(isAdded)
  const [first] = added
  if (first) {
    await changeArtifactSharing(
      env,
      { id: comment.artifactId, visibility: first.visibility },
      { grants: added.map((p) => ({ kind: 'user', id: p.id, level: 'comment' })) },
      by
    )
  }
  const summary = ({ id, email, name }: MentionablePerson): UserSummary => ({ id, email, name })
  return {
    added: added.map(summary),
    cannotRead: without.filter((p) => !isAdded(p)).map(summary)
  }
}

const SHOWN_MAX = 50

/** Unseen mentions on the artifacts whose comments the caller may read now. */
export async function unseenMentions(env: Env, userId: string): Promise<ArtifactMention[]> {
  return (await listUnseenMentions(env, userId))
    .filter((m) => atLeast(artifactLevel(m, userId), 'comment'))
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
