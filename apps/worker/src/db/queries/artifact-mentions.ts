/**
 * D1 queries for `artifact_comment_mentions`. Nothing here gates access:
 * artifacts/mentions.ts does.
 */

import type { UserStatus } from '@ctxlayer/shared'
import type { AccessFields } from '../../artifacts/artifact-access'
import type { Env } from '../../env'
import { grantLevelSql } from './artifact-grants'

const nowSeconds = () => Math.floor(Date.now() / 1000)

export interface MentionRow {
  comment_id: string
  user_id: string
  label: string
}

/** Every mention in the comments on an artifact. */
export async function listMentions(env: Env, artifactId: string): Promise<MentionRow[]> {
  const res = await env.DB.prepare(
    `SELECT m.comment_id, m.user_id, m.label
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

/** Make these the mentions of a comment. */
export async function setMentions(env: Env, commentId: string, mentions: Mention[]): Promise<void> {
  const json = JSON.stringify(Object.fromEntries(mentions.map((m) => [m.userId, m.label])))
  await env.DB.batch([
    env.DB.prepare(
      `DELETE FROM artifact_comment_mentions
       WHERE comment_id = ?1 AND user_id NOT IN (SELECT key FROM json_each(?2))`
    ).bind(commentId, json),
    env.DB.prepare(
      `INSERT INTO artifact_comment_mentions (comment_id, user_id, label, created_at)
       SELECT c.id, j.key, j.value, ?3
       FROM artifact_comments c JOIN json_each(?2) AS j
       WHERE c.id = ?1 AND c.deleted_at IS NULL
       ON CONFLICT (comment_id, user_id) DO UPDATE SET label = excluded.label`
    ).bind(commentId, json, nowSeconds())
  ])
}

export interface MentionablePerson extends AccessFields {
  id: string
  email: string
  name: string | null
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
    `SELECT u.id, u.email, u.name, u.status, a.created_by, a.visibility,
            ${grantLevelSql('u.id')} AS grant_level
     FROM users u JOIN artifacts a ON a.id = ?1
     WHERE u.id IN (SELECT value FROM json_each(?2))`
  )
    .bind(artifactId, JSON.stringify(userIds))
    .all<MentionablePerson>()
  return res.results ?? []
}
