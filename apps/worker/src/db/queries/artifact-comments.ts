/**
 * D1 queries for `artifact_comments` and `artifact_comment_reads`. Nothing here
 * gates access: artifacts/comments.ts does.
 */

import { ARTIFACT_COMMENTS_MAX } from '@ctxlayer/shared'
import type { Env } from '../../env'
import { newId } from './util'

export interface ArtifactCommentRow {
  seq: number
  id: string
  /** The thread it replies to. Null for the comment that starts one. */
  parent_id: string | null
  revision_id: string | null
  author_id: string | null
  author_email: string | null
  author_name: string | null
  via: 'app' | 'agent'
  body: string
  /** JSON `ArtifactQuote`. Only on a comment that starts a thread. */
  quote: string | null
  created_at: number
  edited_at: number | null
  deleted_at: number | null
  resolved_at: number | null
  resolved_by: string | null
  resolved_by_email: string | null
  resolved_by_name: string | null
}

const nowSeconds = () => Math.floor(Date.now() / 1000)

const SELECT_COMMENT = `
  SELECT c.seq, c.id, c.parent_id, c.revision_id, c.author_id, c.via, c.body, c.quote,
         c.created_at, c.edited_at, c.deleted_at, c.resolved_at, c.resolved_by,
         u.email AS author_email, u.name AS author_name,
         r.email AS resolved_by_email, r.name AS resolved_by_name
  FROM artifact_comments c
  LEFT JOIN users u ON u.id = c.author_id
  LEFT JOIN users r ON r.id = c.resolved_by
  WHERE c.artifact_id = ?1`

/** Every comment, oldest first. */
export async function listArtifactComments(
  env: Env,
  artifactId: string
): Promise<ArtifactCommentRow[]> {
  const res = await env.DB.prepare(`${SELECT_COMMENT} ORDER BY c.seq`)
    .bind(artifactId)
    .all<ArtifactCommentRow>()
  return res.results ?? []
}

export async function getArtifactComment(
  env: Env,
  artifactId: string,
  id: string
): Promise<ArtifactCommentRow | null> {
  return env.DB.prepare(`${SELECT_COMMENT} AND c.id = ?2`)
    .bind(artifactId, id)
    .first<ArtifactCommentRow>()
}

/**
 * Add a comment on the version that is current now. A reply reopens its thread.
 * Returns null when it was not added: the artifact is full or has no page, or
 * `threadId` is not a thread of it.
 */
export async function insertArtifactComment(
  env: Env,
  input: {
    artifactId: string
    threadId: string | null
    authorId: string
    via: 'app' | 'agent'
    body: string
    quote: string | null
  }
): Promise<string | null> {
  const id = newId()
  const { artifactId, threadId } = input
  const [inserted] = await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO artifact_comments
         (id, artifact_id, parent_id, revision_id, author_id, via, body, created_at, quote)
       SELECT ?1, a.id, ?3, a.current_rev_id, ?4, ?5, ?6, ?7, ?9
       FROM artifacts a
       WHERE a.id = ?2 AND a.deleted_at IS NULL AND a.current_rev_id IS NOT NULL
         AND (SELECT COUNT(*) FROM artifact_comments n WHERE n.artifact_id = ?2) < ?8
         AND (?3 IS NULL OR EXISTS (SELECT 1 FROM artifact_comments t
                WHERE t.id = ?3 AND t.artifact_id = ?2 AND t.parent_id IS NULL))`
    ).bind(
      id,
      artifactId,
      threadId,
      input.authorId,
      input.via,
      input.body,
      nowSeconds(),
      ARTIFACT_COMMENTS_MAX,
      input.quote
    ),
    env.DB.prepare(
      `UPDATE artifact_comments SET resolved_at = NULL, resolved_by = NULL
       WHERE id = ?1 AND EXISTS (SELECT 1 FROM artifact_comments n WHERE n.id = ?2)`
    ).bind(threadId, id)
  ])
  return (inserted?.meta.changes ?? 0) > 0 ? id : null
}

export async function updateArtifactCommentBody(env: Env, id: string, body: string): Promise<void> {
  await env.DB.prepare(
    `UPDATE artifact_comments SET body = ?1, edited_at = ?2 WHERE id = ?3 AND deleted_at IS NULL`
  )
    .bind(body, nowSeconds(), id)
    .run()
}

/**
 * Remove a comment. One that others replied to loses its text but stays, as the
 * start of the thread; it goes when its last reply does.
 */
export async function deleteArtifactComment(
  env: Env,
  comment: { id: string; parent_id: string | null }
): Promise<void> {
  const { id, parent_id: threadId } = comment
  const unanswered = `NOT EXISTS (SELECT 1 FROM artifact_comments r WHERE r.parent_id = ?1)`
  await env.DB.batch([
    env.DB.prepare(`DELETE FROM artifact_comments WHERE id = ?1 AND ${unanswered}`).bind(id),
    env.DB.prepare(
      `UPDATE artifact_comments SET body = '', quote = NULL, edited_at = NULL, deleted_at = ?2
       WHERE id = ?1`
    ).bind(id, nowSeconds()),
    env.DB.prepare(`DELETE FROM artifact_comment_mentions WHERE comment_id = ?1`).bind(id),
    env.DB.prepare(`DELETE FROM notifications WHERE comment_id = ?1`).bind(id),
    env.DB.prepare(
      `DELETE FROM artifact_comments WHERE id = ?1 AND deleted_at IS NOT NULL AND ${unanswered}`
    ).bind(threadId)
  ])
}

/** `by: null` reopens. Returns whether that changed anything. */
export async function setArtifactThreadResolved(
  env: Env,
  threadId: string,
  by: string | null
): Promise<boolean> {
  const statement = by
    ? env.DB.prepare(
        `UPDATE artifact_comments SET resolved_at = ?2, resolved_by = ?3
         WHERE id = ?1 AND resolved_at IS NULL`
      ).bind(threadId, nowSeconds(), by)
    : env.DB.prepare(
        `UPDATE artifact_comments SET resolved_at = NULL, resolved_by = NULL
         WHERE id = ?1 AND resolved_at IS NOT NULL`
      ).bind(threadId)
  return ((await statement.run()).meta.changes ?? 0) > 0
}

// ----- what is new ---------------------------------------------------------

export async function getLastReadSeq(
  env: Env,
  artifactId: string,
  userId: string
): Promise<number> {
  const row = await env.DB.prepare(
    `SELECT last_seq FROM artifact_comment_reads WHERE artifact_id = ?1 AND user_id = ?2`
  )
    .bind(artifactId, userId)
    .first<{ last_seq: number }>()
  return row?.last_seq ?? 0
}

/** Never moves back, nor past the newest comment there is. */
export async function markArtifactCommentsRead(
  env: Env,
  artifactId: string,
  userId: string,
  seq: number
): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO artifact_comment_reads (artifact_id, user_id, last_seq)
     SELECT ?1, ?2, MIN(?3, COALESCE(MAX(seq), 0)) FROM artifact_comments WHERE artifact_id = ?1
     ON CONFLICT (artifact_id, user_id)
     DO UPDATE SET last_seq = MAX(last_seq, excluded.last_seq)`
  )
    .bind(artifactId, userId, seq)
    .run()
}

export interface CommentCounts {
  /** Threads that are not resolved. */
  open: number
  /** Comments by others that the user has not seen. */
  new: number
}

/** Counts per artifact, for this user. Artifacts without comments are left out. */
export async function countArtifactComments(
  env: Env,
  userId: string,
  artifactIds: string[]
): Promise<Map<string, CommentCounts>> {
  if (artifactIds.length === 0) return new Map()
  // One JSON bind: D1 allows 100 parameters. `IS NOT` counts deleted accounts.
  const res = await env.DB.prepare(
    `SELECT c.artifact_id AS id,
            SUM(c.parent_id IS NULL AND c.resolved_at IS NULL) AS open,
            SUM(c.seq > COALESCE(r.last_seq, 0) AND c.author_id IS NOT ?1
                AND c.deleted_at IS NULL) AS new
     FROM artifact_comments c
     LEFT JOIN artifact_comment_reads r ON r.artifact_id = c.artifact_id AND r.user_id = ?1
     WHERE c.artifact_id IN (SELECT value FROM json_each(?2))
     GROUP BY c.artifact_id`
  )
    .bind(userId, JSON.stringify(artifactIds))
    .all<CommentCounts & { id: string }>()
  return new Map((res.results ?? []).map((r) => [r.id, { open: r.open, new: r.new }]))
}
