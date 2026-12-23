/**
 * What a person may do with an artifact. `artifactLevel` is the single source
 * of truth, for the REST routes, the MCP tools, the upload link and the lists
 * (docs/plan/Q-artifact-comments-and-data.md).
 *
 *   owner    share, transfer, delete      its owner; an admin, in the app
 *   edit     publish and restore versions by grant
 *   comment  read and write comments      by grant
 *   view     open the current version     by grant, or visibility 'org'
 *
 * Agents and upload links always pass the role 'user', so an admin's agent has
 * the rights of a plain member: see mcp/builtins/artifacts.ts.
 *
 * Team and product tags organise; they give no access. A caller without a level
 * must get the same answer as for an artifact that does not exist.
 */

import type { ArtifactGrantLevel, ArtifactLevel } from '@ctxlayer/shared'
import type { ArtifactRow } from '../db/queries/artifacts'

const RANK: Record<ArtifactLevel, number> = { view: 1, comment: 2, edit: 3, owner: 4 }

/** The fields that decide. `grant_level` is the caller's own highest grant. */
export type AccessFields = Pick<ArtifactRow, 'created_by' | 'visibility'> & {
  grant_level: ArtifactGrantLevel | null
}

/** The caller's level, or null when they may not know the artifact exists. */
export function artifactLevel(
  row: AccessFields,
  userId: string,
  role: string
): ArtifactLevel | null {
  if (role === 'admin' || row.created_by === userId) return 'owner'
  // A grant is never below 'view', so the organization adds nothing to one.
  return row.grant_level ?? (row.visibility === 'org' ? 'view' : null)
}

export function atLeast(level: ArtifactLevel | null, needed: ArtifactLevel): boolean {
  return level !== null && RANK[level] >= RANK[needed]
}
