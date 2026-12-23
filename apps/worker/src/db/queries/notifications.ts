/**
 * D1 queries for `notifications`. Nothing here gates access:
 * notifications/inbox.ts does, each time they are shown.
 */

import type { NotificationKind } from '@ctxlayer/shared'
import type { AccessFields } from '../../artifacts/artifact-access'
import type { Env } from '../../env'
import { grantLevelSql } from './artifact-grants'

const nowSeconds = () => Math.floor(Date.now() / 1000)

const INSERT = `INSERT INTO notifications (user_id, kind, artifact_id, comment_id, actor_id, created_at)`

/**
 * Tell the people in the thread and the owner about a comment. Whoever has one for
 * this comment already, because it mentions them, gets no second one.
 */
export async function notifyOfComment(env: Env, commentId: string, actorId: string): Promise<void> {
  const now = nowSeconds()
  await env.DB.batch([
    env.DB.prepare(
      `${INSERT}
       SELECT DISTINCT o.author_id, 'reply', c.artifact_id, c.id, ?2, ?3
       FROM artifact_comments c
       JOIN artifact_comments o ON (o.id = c.parent_id OR o.parent_id = c.parent_id)
       WHERE c.id = ?1 AND o.author_id IS NOT NULL AND o.author_id <> ?2
         AND o.deleted_at IS NULL
       ON CONFLICT DO NOTHING`
    ).bind(commentId, actorId, now),
    env.DB.prepare(
      `${INSERT}
       SELECT a.created_by, 'comment', a.id, c.id, ?2, ?3
       FROM artifact_comments c JOIN artifacts a ON a.id = c.artifact_id
       WHERE c.id = ?1 AND a.created_by IS NOT NULL AND a.created_by <> ?2
       ON CONFLICT DO NOTHING`
    ).bind(commentId, actorId, now)
  ])
}

/**
 * A comment mentions `added` from now on, and besides them only `kept`. Someone who
 * was told about the comment for another reason is told again.
 */
export async function notifyOfMentions(
  env: Env,
  commentId: string,
  actorId: string,
  mentioned: { added: string[]; kept: string[] }
): Promise<void> {
  const added = JSON.stringify(mentioned.added.filter((id) => id !== actorId))
  await env.DB.batch([
    env.DB.prepare(
      `DELETE FROM notifications
       WHERE comment_id = ?1
         AND (user_id IN (SELECT value FROM json_each(?2))
              OR (kind = 'mention' AND user_id NOT IN (SELECT value FROM json_each(?3))))`
    ).bind(commentId, added, JSON.stringify(mentioned.kept)),
    env.DB.prepare(
      `${INSERT}
       SELECT j.value, 'mention', c.artifact_id, c.id, ?3, ?4
       FROM artifact_comments c JOIN json_each(?2) AS j
       WHERE c.id = ?1 AND c.deleted_at IS NULL`
    ).bind(commentId, added, actorId, nowSeconds())
  ])
}

/** An artifact is shared with these people by name. Replaces an earlier one. */
export async function notifyOfShare(
  env: Env,
  artifactId: string,
  actorId: string,
  userIds: string[]
): Promise<void> {
  const people = JSON.stringify(userIds.filter((id) => id !== actorId))
  await env.DB.batch([
    env.DB.prepare(
      `DELETE FROM notifications WHERE artifact_id = ?1 AND comment_id IS NULL
         AND user_id IN (SELECT value FROM json_each(?2))`
    ).bind(artifactId, people),
    env.DB.prepare(`${INSERT} SELECT value, 'share', ?1, NULL, ?3, ?4 FROM json_each(?2)`).bind(
      artifactId,
      people,
      actorId,
      nowSeconds()
    )
  ])
}

export interface NotificationRow extends AccessFields {
  id: number
  kind: NotificationKind
  artifact_id: string
  title: string
  /** Null when a page was shared. */
  thread_id: string | null
  actor_id: string | null
  actor_email: string | null
  actor_name: string | null
  created_at: number
  read_at: number | null
}

const ROWS_MAX = 300

/** Someone's notifications, unread ones first, each with what decides their level. */
export async function listNotificationRows(env: Env, userId: string): Promise<NotificationRow[]> {
  const res = await env.DB.prepare(
    `SELECT n.id, n.kind, n.artifact_id, a.title, COALESCE(c.parent_id, c.id) AS thread_id,
            n.actor_id, u.email AS actor_email, u.name AS actor_name, n.created_at, n.read_at,
            a.created_by, a.visibility, ${grantLevelSql('?1')} AS grant_level
     FROM notifications n
     JOIN artifacts a ON a.id = n.artifact_id
     LEFT JOIN artifact_comments c ON c.id = n.comment_id
     LEFT JOIN users u ON u.id = n.actor_id
     WHERE n.user_id = ?1 AND a.deleted_at IS NULL
     ORDER BY n.read_at IS NOT NULL, n.id DESC
     LIMIT ${ROWS_MAX}`
  )
    .bind(userId)
    .all<NotificationRow>()
  return res.results ?? []
}

/** How many unread mentions someone has on an artifact. */
export async function countUnreadMentions(
  env: Env,
  artifactId: string,
  userId: string
): Promise<number> {
  const row = await env.DB.prepare(
    `SELECT COUNT(*) AS n FROM notifications
     WHERE artifact_id = ?1 AND user_id = ?2 AND kind = 'mention' AND read_at IS NULL`
  )
    .bind(artifactId, userId)
    .first<{ n: number }>()
  return row?.n ?? 0
}

/** Those about the comments on an artifact up to `seq` have been read. */
export async function markCommentNotificationsRead(
  env: Env,
  artifactId: string,
  userId: string,
  seq: number
): Promise<void> {
  await env.DB.prepare(
    `UPDATE notifications SET read_at = ?4
     WHERE user_id = ?2 AND artifact_id = ?1 AND read_at IS NULL AND comment_id IN
       (SELECT id FROM artifact_comments WHERE artifact_id = ?1 AND seq <= ?3)`
  )
    .bind(artifactId, userId, seq, nowSeconds())
    .run()
}

/** The person has opened an artifact that was shared with them. */
export async function markShareRead(env: Env, artifactId: string, userId: string): Promise<void> {
  await env.DB.prepare(
    `UPDATE notifications SET read_at = ?3
     WHERE artifact_id = ?1 AND user_id = ?2 AND comment_id IS NULL AND read_at IS NULL`
  )
    .bind(artifactId, userId, nowSeconds())
    .run()
}

/** Everything up to this one has been read. */
export async function markNotificationsRead(env: Env, userId: string, upTo: number): Promise<void> {
  await env.DB.prepare(
    `UPDATE notifications SET read_at = ?3 WHERE user_id = ?1 AND id <= ?2 AND read_at IS NULL`
  )
    .bind(userId, upTo, nowSeconds())
    .run()
}

/** Delete those that were read before the cutoff; returns how many. */
export async function pruneNotifications(env: Env, olderThanSec: number): Promise<number> {
  const res = await env.DB.prepare(`DELETE FROM notifications WHERE read_at < ?1`)
    .bind(nowSeconds() - olderThanSec)
    .run()
  return res.meta.changes ?? 0
}
