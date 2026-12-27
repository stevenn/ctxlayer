/**
 * D1 queries for `artifact_grants`: who an artifact is shared with by name, and
 * the ownership transfer that goes with it. Nothing here gates access; callers
 * check artifacts/artifact-access.ts.
 */

import type { ArtifactGrantLevel, ArtifactVisibility } from '@ctxlayer/shared'
import type { Env } from '../../env'

export type GranteeKind = 'user' | 'team'

export interface ArtifactGrantRow {
  kind: GranteeKind
  id: string
  /** A person's name, or a team's display name. */
  name: string | null
  /** People only. */
  email: string | null
  level: ArtifactGrantLevel
}

/** `level: null` removes the grant. */
export interface GrantChange {
  kind: GranteeKind
  id: string
  level: ArtifactGrantLevel | null
}

const nowSeconds = () => Math.floor(Date.now() / 1000)

/**
 * SQL for a user's highest grant on artifact `a`, direct or through a team they
 * are in now. NULL without one. `param` is the bound user id, e.g. `?2`.
 */
export const grantLevelSql = (param: string) => `
  (SELECT g.level FROM artifact_grants g
   WHERE g.artifact_id = a.id
     AND (g.user_id = ${param}
          OR g.team_id IN (SELECT tm.team_id FROM team_members tm WHERE tm.user_id = ${param}))
   ORDER BY CASE g.level WHEN 'edit' THEN 3 WHEN 'comment' THEN 2 ELSE 1 END DESC
   LIMIT 1)`

export async function listArtifactGrants(
  env: Env,
  artifactId: string
): Promise<ArtifactGrantRow[]> {
  const res = await env.DB.prepare(
    `SELECT CASE WHEN g.team_id IS NULL THEN 'user' ELSE 'team' END AS kind,
            COALESCE(g.team_id, g.user_id) AS id,
            COALESCE(t.display_name, u.name) AS name, u.email, g.level
     FROM artifact_grants g
     LEFT JOIN users u ON u.id = g.user_id
     LEFT JOIN teams t ON t.id = g.team_id
     WHERE g.artifact_id = ?1
     ORDER BY kind, COALESCE(t.display_name, u.email)`
  )
    .bind(artifactId)
    .all<ArtifactGrantRow>()
  return res.results ?? []
}

/** Apply a change of visibility and of grants together, or not at all. */
export async function applyArtifactSharing(
  env: Env,
  artifactId: string,
  change: { visibility?: ArtifactVisibility; grants: GrantChange[]; grantedBy: string }
): Promise<void> {
  const statements: D1PreparedStatement[] = []
  if (change.visibility) {
    statements.push(
      env.DB.prepare(
        `UPDATE artifacts SET visibility = ?1, updated_at = ?2
         WHERE id = ?3 AND deleted_at IS NULL`
      ).bind(change.visibility, nowSeconds(), artifactId)
    )
  }
  for (const { kind, id, level } of change.grants) {
    // Not user input: `kind` is one of two literals.
    const column = kind === 'team' ? 'team_id' : 'user_id'
    statements.push(
      level === null
        ? env.DB.prepare(
            `DELETE FROM artifact_grants WHERE artifact_id = ?1 AND ${column} = ?2`
          ).bind(artifactId, id)
        : env.DB.prepare(
            `INSERT INTO artifact_grants (artifact_id, ${column}, level, granted_by, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT (artifact_id, ${column}) WHERE ${column} IS NOT NULL
             DO UPDATE SET level = excluded.level, granted_by = excluded.granted_by`
          ).bind(artifactId, id, level, change.grantedBy, nowSeconds())
    )
  }
  if (statements.length > 0) await env.DB.batch(statements)
}

/**
 * Hand an artifact to another person. The previous owner keeps 'edit'. A public link
 * goes: whether the page is public is for the new owner to decide. Every
 * statement requires that `from` is still the owner, so of two transfers at the
 * same time only one happens. Returns whether this one did.
 */
export async function transferArtifact(
  env: Env,
  artifactId: string,
  change: { from: string | null; to: string; actorId: string }
): Promise<boolean> {
  const { from, to, actorId } = change
  const stillOwned = `(SELECT 1 FROM artifacts WHERE id = ?1 AND created_by IS ?2 AND deleted_at IS NULL)`
  const statements: D1PreparedStatement[] = [
    env.DB.prepare(
      `DELETE FROM artifact_grants
       WHERE artifact_id = ?1 AND user_id = ?3 AND EXISTS ${stillOwned}`
    ).bind(artifactId, from, to),
    env.DB.prepare(
      `DELETE FROM artifact_public_links WHERE artifact_id = ?1 AND EXISTS ${stillOwned}`
    ).bind(artifactId, from)
  ]
  if (from !== null) {
    statements.push(
      env.DB.prepare(
        `INSERT INTO artifact_grants (artifact_id, user_id, level, granted_by, created_at)
         SELECT ?1, ?2, 'edit', ?3, ?4 WHERE EXISTS ${stillOwned}
         ON CONFLICT (artifact_id, user_id) WHERE user_id IS NOT NULL
         DO UPDATE SET level = excluded.level, granted_by = excluded.granted_by`
      ).bind(artifactId, from, actorId, nowSeconds())
    )
  }
  statements.push(
    env.DB.prepare(
      `UPDATE artifacts SET created_by = ?3
       WHERE id = ?1 AND created_by IS ?2 AND deleted_at IS NULL`
    ).bind(artifactId, from, to)
  )
  const results = await env.DB.batch(statements)
  return (results.at(-1)?.meta.changes ?? 0) > 0
}
