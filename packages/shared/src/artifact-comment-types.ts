import { z } from 'zod'
import { ArtifactQuote } from './artifact-page-link'
import { UserSummary } from './docs-types'

// Comments on a hosted artifact (docs/plan/Q-artifact-comments-and-data.md).

export const ARTIFACT_COMMENT_MAX_CHARS = 4000
export const ARTIFACT_COMMENTS_MAX = 1000
export const ARTIFACT_MENTIONS_MAX = 20

/** What follows the `@` when this person is mentioned: their name, else their address up to its `@`. */
export const mentionLabel = (u: { name?: string | null; email: string }): string =>
  u.name || u.email.split('@')[0] || u.email

const MentionedIds = z.array(z.string().min(1)).max(ARTIFACT_MENTIONS_MAX).optional()

/** Plain text. It is never rendered as HTML or Markdown. */
export const ArtifactCommentText = z.string().trim().min(1).max(ARTIFACT_COMMENT_MAX_CHARS)

export const ArtifactComment = z.object({
  id: z.string(),
  // The order, and what `lastReadSeq` compares with.
  seq: z.number(),
  // Null when deleted, and once the author's account is.
  author: UserSummary.nullish(),
  // Posted by the author's agent.
  viaAgent: z.boolean(),
  // Empty when deleted: only a thread that still has replies is kept.
  text: z.string(),
  createdAt: z.number(),
  editedAt: z.number().nullish(),
  deleted: z.boolean(),
  // Written on a version that is no longer the current one.
  onEarlierVersion: z.boolean(),
  // The names that follow an `@` in the text and mean a person.
  mentions: z.array(z.string()),
  mentionsMe: z.boolean(),
  // The caller wrote it, so they may change it.
  mine: z.boolean(),
  canDelete: z.boolean()
})
export type ArtifactComment = z.infer<typeof ArtifactComment>

export const ArtifactCommentThread = ArtifactComment.extend({
  // The text on the page it is about, as its author's browser sent it. Null for the
  // whole page, and when deleted.
  quote: ArtifactQuote.nullish(),
  resolvedAt: z.number().nullish(),
  resolvedBy: UserSummary.nullish(),
  canResolve: z.boolean(),
  // Oldest first.
  replies: z.array(ArtifactComment)
})
export type ArtifactCommentThread = z.infer<typeof ArtifactCommentThread>

export const ArtifactComments = z.object({
  // Newest first.
  threads: z.array(ArtifactCommentThread),
  // The caller has seen everything up to this one.
  lastReadSeq: z.number(),
  // Mentions of the caller that they have not seen, also in older comments.
  newMentions: z.number(),
  lastSeq: z.number()
})
export type ArtifactComments = z.infer<typeof ArtifactComments>

export const CreateArtifactCommentRequest = z
  .object({
    text: ArtifactCommentText,
    // The thread to reply to. Omit to start one.
    threadId: z.string().min(1).optional(),
    quote: ArtifactQuote.optional(),
    // User ids. Each counts only when the text has `@` with their `mentionLabel`.
    mentions: MentionedIds
  })
  .refine((c) => !(c.quote && c.threadId), 'A reply is about its thread, not about a quote.')
export type CreateArtifactCommentRequest = z.infer<typeof CreateArtifactCommentRequest>

// `mentions` adds to who it mentioned. Whoever is no longer in the text drops out.
export const UpdateArtifactCommentRequest = z.object({
  text: ArtifactCommentText,
  mentions: MentionedIds
})
export type UpdateArtifactCommentRequest = z.infer<typeof UpdateArtifactCommentRequest>

/** The answer to posting or changing a comment. */
export const SavedArtifactComment = z.object({
  // Mentioned, and given comment access because of that.
  added: z.array(UserSummary),
  // Mentioned, but without access: their account is not active, or it was taken away.
  cannotRead: z.array(UserSummary)
})
export type SavedArtifactComment = z.infer<typeof SavedArtifactComment>

/** GET /api/artifacts/mentions: where the caller is mentioned and has not looked yet. */
export const ArtifactMention = z.object({
  artifactId: z.string(),
  title: z.string(),
  threadId: z.string(),
  author: UserSummary.nullish(),
  createdAt: z.number()
})
export type ArtifactMention = z.infer<typeof ArtifactMention>

export const ResolveArtifactThreadRequest = z.object({ resolved: z.boolean() })
export type ResolveArtifactThreadRequest = z.infer<typeof ResolveArtifactThreadRequest>

export const MarkArtifactCommentsReadRequest = z.object({ seq: z.number().int().min(0) })
export type MarkArtifactCommentsReadRequest = z.infer<typeof MarkArtifactCommentsReadRequest>
