/**
 * Authorization predicates for artifacts, the single source of truth for who
 * may read and who may write one. Pure functions, like skills/skill-access.ts.
 *
 *   read  = admin OR owner OR visibility 'org'
 *   write = owner OR admin   (share, revert, delete)
 *
 * That is the app. Agents get less: see mcp/builtins/artifacts.ts.
 *
 * Team and product tags organise; they do not gate reads. A caller who may not
 * read an artifact must get the same answer as for one that does not exist.
 */

import type { ArtifactRow } from '../db/queries/artifacts'

export function canReadArtifact(
  row: Pick<ArtifactRow, 'created_by' | 'visibility'>,
  userId: string,
  role: string
): boolean {
  return canWriteArtifact(row, userId, role) || row.visibility === 'org'
}

export function canWriteArtifact(
  row: Pick<ArtifactRow, 'created_by'>,
  userId: string,
  role: string
): boolean {
  return role === 'admin' || row.created_by === userId
}
