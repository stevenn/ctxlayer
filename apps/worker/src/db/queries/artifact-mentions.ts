/**
 * D1 queries for `artifact_comment_mentions`. Nothing here gates access:
 * artifacts/mentions.ts does.
 */

import type { ArtifactGrantLevel, Role, UserStatus } from '@ctxlayer/shared'
import type { AccessFields } from '../../artifacts/artifact-access'
import type { Env } from '../../env'
import { grantLevelSql } from './artifact-grants'

const nowSeconds = () => Math.floor(Date.now() / 1000)

export interface MentionRow {
  comment_id: string
  user_id: string
  label: string
  seen_at: number | null
}

/** Every mention in the comments on an artifact. */
export async function listMentions(env: Env, artifactId: string): Promise<MentionRow[]> {
  const res = await env.DB.prepare(
    `SELECT m.comment_id, m.user_id, m.label, m.seen_at
     FROM artifact_comment_mentions m JOIN artifact_comments c ON c.id = m.comment_id
     WHERE c.artifact_id = ?1`
  )
    .bind(artifactId)
    .all<MentionRow>()
  return res.results ?? []
}

export interface Mention {
  userId: string
  label: string
}

/**
 * Make these the mentions of a comment. Ones that stay keep whether they were
 * seen. Someone who mentions themself has seen it.
 */
export async function setMentions(
  env: Env,
  commentId: string,
  authorId: string,
  mentions: Mention[]
): Promise<void> {
  const json = JSON.stringify(Object.fromEntries(mentions.map((m) => [m.userId, m.label])))
  await env.DB.batch([
    env.DB.prepare(
      `DELETE FROM artifact_comment_mentions
       WHERE comment_id = ?1 AND user_id NOT IN (SELECT key FROM json_each(?2))`
    ).bind(commentId, json),
    env.DB.prepare(
      `INSERT INTO artifact_comment_mentions (comment_id, user_id, label, created_at, seen_at)
       SELECT c.id, j.key, j.value, ?3, CASE WHEN j.key = ?4 THEN ?3 END
       FROM artifact_comments c JOIN json_each(?2) AS j
       WHERE c.id = ?1 AND c.deleted_at IS NULL
       ON CONFLICT (comment_id, user_id) DO UPDATE SET label = excluded.label`
    ).bind(commentId, json, nowSeconds(), authorId)
  ])
}

export interface MentionablePerson extends AccessFields {
  id: string
  email: string
  name: string | null
  role: Role
  status: UserStatus
}

/** These accounts, each with what decides their level on the artifact. */
export async function peopleForArtifact(
  env: Env,
  artifactId: string,
  userIds: string[]
): Promise<MentionablePerson[]> {
  if (userIds.length === 0) return []
  const res = await env.DB.prepare(
    `SELECT u.id, u.email, u.name, u.role, u.status, a.created_by, a.visibility,
            ${grantLevelSql('u.id')} AS grant_level
     FROM users u JOIN artifacts a ON a.id = ?1
     WHERE u.id IN (SELECT value FROM json_each(?2))`
  )
    .bind(artifactId, JSON.stringify(userIds))
    .all<MentionablePerson>()
  return res.results ?? []
}

export interface UnseenMentionRow {
  artifact_id: string
  title: string
  thread_id: string
  author_id: string | null
  author_email: string | null
  author_name: string | null
  created_at: number
  created_by: string | null
  visibility: 'private' | 'org'
  grant_level: ArtifactGrantLevel | null
}

/** Where someone is mentioned and has not looked yet, newest first. */
export async function listUnseenMentions(env: Env, userId: string): Promise<UnseenMentionRow[]> {
  const res = await env.DB.prepare(
    `SELECT a.id AS artifact_id, a.title, COALESCE(c.parent_id, c.id) AS thread_id,
            c.author_id, u.email AS author_email, u.name AS author_name, m.created_at,
            a.created_by, a.visibility, ${grantLevelSql('?1')} AS grant_level
     FROM artifact_comment_mentions m
     JOIN artifact_comments c ON c.id = m.comment_id
     JOIN artifacts a ON a.id = c.artifact_id
     LEFT JOIN users u ON u.id = c.author_id
     WHERE m.user_id = ?1 AND m.seen_at IS NULL AND a.deleted_at IS NULL
     ORDER BY m.created_at DESC, c.seq DESC
     LIMIT 200`
  )
    .bind(userId)
    .all<UnseenMentionRow>()
  return res.results ?? []
}

/** The mentions of someone in the comments up to `seq` have been seen. */
export async function markMentionsSeen(
  env: Env,
  artifactId: string,
  userId: string,
  seq: number
): Promise<void> {
  await env.DB.prepare(
    `UPDATE artifact_comment_mentions SET seen_at = ?4
     WHERE user_id = ?2 AND seen_at IS NULL AND comment_id IN
       (SELECT id FROM artifact_comments WHERE artifact_id = ?1 AND seq <= ?3)`
  )
    .bind(artifactId, userId, seq, nowSeconds())
    .run()
}
