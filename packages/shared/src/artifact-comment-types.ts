import { z } from 'zod'
import { ArtifactQuote } from './artifact-page-link'
import { UserSummary } from './docs-types'

// Comments on a hosted artifact (docs/plan/Q-artifact-comments-and-data.md).

export const ARTIFACT_COMMENT_MAX_CHARS = 4000
export const ARTIFACT_COMMENTS_MAX = 1000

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
  lastSeq: z.number()
})
export type ArtifactComments = z.infer<typeof ArtifactComments>

export const CreateArtifactCommentRequest = z
  .object({
    text: ArtifactCommentText,
    // The thread to reply to. Omit to start one.
    threadId: z.string().min(1).optional(),
    quote: ArtifactQuote.optional()
  })
  .refine((c) => !(c.quote && c.threadId), 'A reply is about its thread, not about a quote.')
export type CreateArtifactCommentRequest = z.infer<typeof CreateArtifactCommentRequest>

export const UpdateArtifactCommentRequest = z.object({ text: ArtifactCommentText })
export type UpdateArtifactCommentRequest = z.infer<typeof UpdateArtifactCommentRequest>

export const ResolveArtifactThreadRequest = z.object({ resolved: z.boolean() })
export type ResolveArtifactThreadRequest = z.infer<typeof ResolveArtifactThreadRequest>

export const MarkArtifactCommentsReadRequest = z.object({ seq: z.number().int().min(0) })
export type MarkArtifactCommentsReadRequest = z.infer<typeof MarkArtifactCommentsReadRequest>
