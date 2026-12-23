/**
 * D1 queries for `artifact_data`, the shared data of a page. Nothing here gates
 * access: artifacts/data.ts does.
 */

import {
  ARTIFACT_DATA_CHANGES_PER_MINUTE,
  ARTIFACT_DATA_MAX_ENTRIES,
  ARTIFACT_DATA_MAX_PERSONAL
} from '@ctxlayer/shared'
import type { Env } from '../../env'

export interface ArtifactDataRow {
  key: string
  /** '' for a shared entry, else the id of the person whose entry it is. */
  person: string
  value: string
  author_id: string | null
  author_name: string | null
  via: 'app' | 'agent'
  updated_at: number
}

export async function listArtifactData(env: Env, artifactId: string): Promise<ArtifactDataRow[]> {
  const res = await env.DB.prepare(
    `SELECT d.key, d.person, d.value, d.author_id, u.name AS author_name, d.via, d.updated_at
     FROM artifact_data d LEFT JOIN users u ON u.id = d.author_id
     WHERE d.artifact_id = ?1 ORDER BY d.key, d.updated_at, d.person`
  )
    .bind(artifactId)
    .all<ArtifactDataRow>()
  return res.results ?? []
}

/** Count these changes against the person's limit. False when they do not fit. */
export async function takeArtifactDataChanges(
  env: Env,
  artifactId: string,
  userId: string,
  changes: number
): Promise<boolean> {
  if (changes > ARTIFACT_DATA_CHANGES_PER_MINUTE) return false
  // One statement, so that two requests cannot both take the last place.
  const row = await env.DB.prepare(
    `INSERT INTO artifact_data_writes (artifact_id, user_id, minute, changes)
     VALUES (?1, ?2, ?3, ?4)
     ON CONFLICT (artifact_id, user_id) DO UPDATE SET
       changes = CASE WHEN minute = excluded.minute THEN changes ELSE 0 END + excluded.changes,
       minute = excluded.minute
     WHERE minute <> excluded.minute OR changes + excluded.changes <= ?5
     RETURNING changes`
  )
    .bind(
      artifactId,
      userId,
      Math.floor(Date.now() / 60_000),
      changes,
      ARTIFACT_DATA_CHANGES_PER_MINUTE
    )
    .first()
  return row !== null
}

export interface DataChange {
  key: string
  person: string
  /** JSON. Null removes the entry. */
  value: string | null
}

/** Apply the changes in one go. Returns the positions of those for which there was no room. */
export async function changeArtifactData(
  env: Env,
  artifactId: string,
  changes: DataChange[],
  by: { actorId: string; via: 'app' | 'agent' }
): Promise<number[]> {
  const now = Math.floor(Date.now() / 1000)
  const results = await env.DB.batch<{ key: string }>([
    ...changes.map((c) =>
      c.value === null
        ? env.DB.prepare(
            `DELETE FROM artifact_data WHERE artifact_id = ?1 AND key = ?2 AND person = ?3`
          ).bind(artifactId, c.key, c.person)
        : env.DB.prepare(
            `INSERT INTO artifact_data (artifact_id, key, person, value, author_id, via, updated_at)
             SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7
             WHERE ((SELECT COUNT(*) FROM artifact_data WHERE artifact_id = ?1) < ?8
                    AND (?3 = '' OR (SELECT COUNT(*) FROM artifact_data
                                     WHERE artifact_id = ?1 AND person = ?3) < ?9))
                OR EXISTS (SELECT 1 FROM artifact_data
                           WHERE artifact_id = ?1 AND key = ?2 AND person = ?3)
             ON CONFLICT (artifact_id, key, person) DO UPDATE SET
               value = excluded.value, author_id = excluded.author_id,
               via = excluded.via, updated_at = excluded.updated_at
             RETURNING key`
          ).bind(
            artifactId,
            c.key,
            c.person,
            c.value,
            by.actorId,
            by.via,
            now,
            ARTIFACT_DATA_MAX_ENTRIES,
            ARTIFACT_DATA_MAX_PERSONAL
          )
    ),
    nextVersion(env, artifactId)
  ])
  return changes.flatMap((c, i) => (c.value !== null && !results[i]?.results?.length ? [i] : []))
}

export async function clearArtifactData(env: Env, artifactId: string): Promise<void> {
  await env.DB.batch([
    env.DB.prepare(`DELETE FROM artifact_data WHERE artifact_id = ?1`).bind(artifactId),
    nextVersion(env, artifactId)
  ])
}

export async function setArtifactDataOpen(
  env: Env,
  artifactId: string,
  open: boolean
): Promise<void> {
  await env.DB.prepare(`UPDATE artifacts SET data_open = ?1 WHERE id = ?2`)
    .bind(open ? 1 : 0, artifactId)
    .run()
}

function nextVersion(env: Env, artifactId: string): D1PreparedStatement {
  return env.DB.prepare(`UPDATE artifacts SET data_version = data_version + 1 WHERE id = ?1`).bind(
    artifactId
  )
}
