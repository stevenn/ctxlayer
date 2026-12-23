/**
 * Comments on an artifact, shared by the REST routes and the agent tools: who
 * may do what with one, the threads as a caller sees them, and the audit trail.
 * Callers have checked that the actor has the level 'comment'
 * (docs/plan/Q-artifact-comments-and-data.md, phase 2).
 *
 * The text is what other people wrote. A path that returns it to an agent must
 * run it through the gate in mcp/provenance.ts.
 */

import {
  ARTIFACT_COMMENTS_MAX,
  type ArtifactComment,
  type ArtifactComments,
  type ArtifactLevel,
  type ArtifactQuote,
  type SavedArtifactComment,
  type UserSummary
} from '@ctxlayer/shared'
import { audit } from '../audit/log'
import {
  countArtifactComments,
  deleteArtifactComment,
  getArtifactComment,
  getLastReadSeq,
  insertArtifactComment,
  listArtifactComments,
  markArtifactCommentsRead,
  setArtifactThreadResolved,
  updateArtifactCommentBody,
  type ArtifactCommentRow,
  type CommentCounts
} from '../db/queries/artifact-comments'
import { listMentions } from '../db/queries/artifact-mentions'
import {
  countUnreadMentions,
  markCommentNotificationsRead,
  notifyOfComment
} from '../db/queries/notifications'
import type { Env } from '../env'
import { artifactLevel, atLeast, type AccessFields } from './artifact-access'
import { queueEmails } from '../notifications/email'
import { saveMentions } from './mentions'

export interface Actor {
  userId: string
  level: ArtifactLevel
}

type CommentFields = Pick<ArtifactCommentRow, 'author_id' | 'parent_id' | 'deleted_at'>

const isAuthor = (c: CommentFields, userId: string) => c.author_id === userId

export const canChangeComment = (c: CommentFields, { userId }: Actor) =>
  c.deleted_at === null && isAuthor(c, userId)

export const canDeleteComment = (c: CommentFields, { userId, level }: Actor) =>
  c.deleted_at === null && (isAuthor(c, userId) || level === 'owner')

export const canResolveThread = (c: CommentFields, { userId, level }: Actor) =>
  c.parent_id === null && (isAuthor(c, userId) || atLeast(level, 'edit'))

/** Every thread, as this person sees it. */
export async function readComments(
  env: Env,
  artifact: { id: string; current_rev_id: string | null },
  actor: Actor
): Promise<ArtifactComments> {
  const [rows, lastReadSeq, mentions, newMentions] = await Promise.all([
    listArtifactComments(env, artifact.id),
    getLastReadSeq(env, artifact.id, actor.userId),
    listMentions(env, artifact.id),
    countUnreadMentions(env, artifact.id, actor.userId)
  ])
  const ofActor = mentions.filter((m) => m.user_id === actor.userId)
  const view = (c: ArtifactCommentRow): ArtifactComment => ({
    id: c.id,
    seq: c.seq,
    author: c.deleted_at === null ? person(c.author_id, c.author_email, c.author_name) : null,
    viaAgent: c.via === 'agent',
    text: c.body,
    createdAt: c.created_at,
    editedAt: c.edited_at,
    deleted: c.deleted_at !== null,
    onEarlierVersion: c.revision_id !== artifact.current_rev_id,
    mentions: [...new Set(mentions.filter((m) => m.comment_id === c.id).map((m) => m.label))],
    mentionsMe: ofActor.some((m) => m.comment_id === c.id),
    mine: canChangeComment(c, actor),
    canDelete: canDeleteComment(c, actor)
  })
  const replies = new Map<string | null, ArtifactCommentRow[]>()
  for (const c of rows) {
    const siblings = replies.get(c.parent_id)
    if (siblings) siblings.push(c)
    else replies.set(c.parent_id, [c])
  }
  const threads = (replies.get(null) ?? []).reverse().map((c) => ({
    ...view(c),
    quote: c.quote ? (JSON.parse(c.quote) as ArtifactQuote) : null,
    resolvedAt: c.resolved_at,
    resolvedBy: person(c.resolved_by, c.resolved_by_email, c.resolved_by_name),
    canResolve: canResolveThread(c, actor),
    replies: (replies.get(c.id) ?? []).map(view)
  }))
  return {
    threads,
    lastReadSeq,
    newMentions,
    lastSeq: rows.at(-1)?.seq ?? 0
  }
}

type By = { actorId: string; via: 'app' | 'agent' }

/** Start a thread, or reply to one. */
export async function addComment(
  env: Env,
  artifactId: string,
  input: { text: string; threadId?: string; quote?: ArtifactQuote; mentions?: string[] },
  by: By
): Promise<
  ({ id: string; threadId: string } & SavedArtifactComment) | { error: 'thread_not_found' | 'full' }
> {
  const id = await insertArtifactComment(env, {
    artifactId,
    threadId: input.threadId ?? null,
    authorId: by.actorId,
    via: by.via,
    body: input.text,
    quote: input.quote ? JSON.stringify(input.quote) : null
  })
  if (!id) {
    const thread = input.threadId && (await getArtifactComment(env, artifactId, input.threadId))
    const missing = input.threadId && (!thread || thread.parent_id !== null)
    return { error: missing ? 'thread_not_found' : 'full' }
  }
  const threadId = input.threadId ?? id
  await log(env, 'artifact.comment', artifactId, by, { commentId: id, threadId })
  const comment = { id, artifactId, text: input.text }
  const saved = await saveMentions(env, comment, input.mentions ?? [], by)
  // After the mentions: being mentioned comes before the other reasons to be told.
  await queueEmails(env, await notifyOfComment(env, id, by.actorId))
  return { id, threadId, ...saved }
}

/** Change the text of one's own comment. */
export async function changeComment(
  env: Env,
  comment: { id: string; artifactId: string },
  input: { text: string; mentions?: string[] },
  by: By
): Promise<SavedArtifactComment> {
  await updateArtifactCommentBody(env, comment.id, input.text)
  return saveMentions(env, { ...comment, text: input.text }, input.mentions ?? [], by)
}

/** The caller has seen everything up to `seq`, so what their inbox has about it too. */
export async function markCommentsRead(
  env: Env,
  artifactId: string,
  userId: string,
  seq: number
): Promise<void> {
  await markArtifactCommentsRead(env, artifactId, userId, seq)
  await markCommentNotificationsRead(env, artifactId, userId, seq)
}

export const FULL_MESSAGE = `This page has ${ARTIFACT_COMMENTS_MAX} comments, the most it can hold.`

export async function removeComment(
  env: Env,
  artifactId: string,
  comment: ArtifactCommentRow,
  by: By
): Promise<void> {
  await deleteArtifactComment(env, comment)
  await log(env, 'artifact.comment_delete', artifactId, by, {
    commentId: comment.id,
    authorId: comment.author_id
  })
}

export async function resolveThread(
  env: Env,
  artifactId: string,
  threadId: string,
  resolved: boolean,
  by: By
): Promise<void> {
  if (!(await setArtifactThreadResolved(env, threadId, resolved ? by.actorId : null))) return
  const action = resolved ? 'artifact.comment_resolve' : 'artifact.comment_reopen'
  await log(env, action, artifactId, by, { threadId })
}

/**
 * Comment counts for the artifacts where the caller has 'comment'. The others get
 * none: a viewer may not know there are comments.
 */
export async function commentCounts(
  env: Env,
  userId: string,
  rows: (AccessFields & { id: string })[]
): Promise<(id: string) => CommentCounts | null> {
  const ids = rows
    .filter((row) => atLeast(artifactLevel(row, userId), 'comment'))
    .map((row) => row.id)
  const allowed = new Set(ids)
  const counts = await countArtifactComments(env, userId, ids)
  return (id) => (allowed.has(id) ? (counts.get(id) ?? { open: 0, new: 0 }) : null)
}

// Never the text: the audit log outlives a deleted comment.
const log = (env: Env, action: string, target: string, by: By, meta: Record<string, unknown>) =>
  audit(env, { actorId: by.actorId, action, target, meta: { via: by.via, ...meta } })

function person(id: string | null, email: string | null, name: string | null): UserSummary | null {
  return id ? { id, email: email ?? '', name } : null
}
