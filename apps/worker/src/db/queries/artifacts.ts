/**
 * D1 queries for `artifacts`, `artifact_revisions` and `artifact_tags`.
 *
 * Nothing here gates access: callers check artifacts/artifact-access.ts, for
 * which rows carry the caller's `grant_level`. An artifact is only returned once it has
 * a stored version, and a revision only once its R2 object is written.
 */

import {
  suggestSlug,
  type ArtifactGrantLevel,
  type ArtifactVisibility,
  type DocTags
} from '@ctxlayer/shared'
import type { Env } from '../../env'
import { grantLevelSql } from './artifact-grants'
import type { TagKind } from './doc-tags'
import { buildPatchUpdate, isUniqueViolation, newId, randomSuffix } from './util'

export interface ArtifactRow {
  id: string
  slug: string
  title: string
  description: string
  visibility: ArtifactVisibility
  current_rev_id: string
  /** The owner. Null once their account is deleted. */
  created_by: string | null
  created_by_email: string | null
  created_by_name: string | null
  created_at: number
  updated_at: number
  byte_size: number
  /** Who published the current version: the owner, or someone who may edit. */
  published_by: string | null
  published_by_email: string | null
  published_by_name: string | null
  /** The highest grant of the user it was read for, not counting ownership. */
  grant_level: ArtifactGrantLevel | null
  /** People and teams it is shared with by name. */
  grant_count: number
  /** 1 when it has a public link, whether or not the deployment serves those. */
  has_public_link: number
  /** 1 when everyone who can view it may change its shared data. */
  data_open: number
  /** Goes up with every change to its shared data. */
  data_version: number
  has_data: number
  /** JSON array of [kind, value] pairs. */
  tags_json: string
}

export interface ArtifactRevisionRow {
  id: string
  author_id: string | null
  author_email: string | null
  author_name: string | null
  byte_size: number
  content_hash: string
  created_at: number
}

const nowSeconds = () => Math.floor(Date.now() / 1000)

// The inner join on the current revision is what hides an artifact whose
// first upload never completed. ?1 is the user it is read for.
const SELECT_ARTIFACT = `
  SELECT a.id, a.slug, a.title, a.description, a.visibility, a.current_rev_id,
         a.created_by, a.created_at, a.updated_at,
         u.email AS created_by_email, u.name AS created_by_name,
         r.byte_size, r.author_id AS published_by,
         p.email AS published_by_email, p.name AS published_by_name,
         ${grantLevelSql('?1')} AS grant_level,
         (SELECT COUNT(*) FROM artifact_grants c WHERE c.artifact_id = a.id) AS grant_count,
         EXISTS (SELECT 1 FROM artifact_public_links l WHERE l.artifact_id = a.id) AS has_public_link,
         a.data_open, a.data_version,
         EXISTS (SELECT 1 FROM artifact_data d WHERE d.artifact_id = a.id) AS has_data,
         (SELECT json_group_array(json_array(t.tag_kind, t.tag_value))
            FROM artifact_tags t WHERE t.artifact_id = a.id) AS tags_json
  FROM artifacts a
  JOIN artifact_revisions r ON r.id = a.current_rev_id
  LEFT JOIN users u ON u.id = a.created_by
  LEFT JOIN users p ON p.id = r.author_id
  WHERE a.deleted_at IS NULL`

/** Just the row, whether or not a page has landed. For the publishing side. */
export interface ArtifactHead {
  id: string
  title: string
  description: string
  visibility: ArtifactVisibility
  created_by: string | null
  current_rev_id: string | null
  grant_level: ArtifactGrantLevel | null
  data_open: number
  data_version: number
}

export async function getArtifactHead(
  env: Env,
  idOrSlug: string,
  userId: string
): Promise<ArtifactHead | null> {
  return env.DB.prepare(
    `SELECT a.id, a.title, a.description, a.visibility, a.created_by, a.current_rev_id,
            a.data_open, a.data_version, ${grantLevelSql('?2')} AS grant_level
     FROM artifacts a WHERE (a.id = ?1 OR a.slug = ?1) AND a.deleted_at IS NULL`
  )
    .bind(idOrSlug, userId)
    .first<ArtifactHead>()
}

/** Without a user, `grant_level` is null: enough to see that it exists. */
export async function getArtifactById(
  env: Env,
  id: string,
  userId: string | null = null
): Promise<ArtifactRow | null> {
  return env.DB.prepare(`${SELECT_ARTIFACT} AND a.id = ?2`).bind(userId, id).first<ArtifactRow>()
}

/**
 * What the caller may be able to read, newest first. Narrows the rows only:
 * artifacts/artifact-lookup.ts decides on each.
 */
export async function listArtifactCandidates(env: Env, userId: string): Promise<ArtifactRow[]> {
  const res = await env.DB.prepare(
    `${SELECT_ARTIFACT} AND (a.visibility = 'org' OR a.created_by = ?1
                             OR ${grantLevelSql('?1')} IS NOT NULL)
     ORDER BY a.updated_at DESC, a.id`
  )
    .bind(userId)
    .all<ArtifactRow>()
  return res.results ?? []
}

export interface ArtifactOwnerRow {
  id: string
  title: string
  updated_at: number
  created_by: string | null
  created_by_email: string | null
  created_by_name: string | null
}

/** Every artifact with its owner, for admins. Nothing else about it. */
export async function listArtifactOwners(env: Env): Promise<ArtifactOwnerRow[]> {
  const res = await env.DB.prepare(
    `SELECT a.id, a.title, a.updated_at, a.created_by,
            u.email AS created_by_email, u.name AS created_by_name
     FROM artifacts a
     JOIN artifact_revisions r ON r.id = a.current_rev_id
     LEFT JOIN users u ON u.id = a.created_by
     WHERE a.deleted_at IS NULL
     ORDER BY a.updated_at DESC, a.id`
  ).all<ArtifactOwnerRow>()
  return res.results ?? []
}

/** Insert a private artifact with no version yet. Returns its id. */
export async function createArtifact(
  env: Env,
  input: { title: string; description: string; createdBy: string }
): Promise<string> {
  const id = newId()
  const now = nowSeconds()
  const baseSlug = suggestSlug('artifact', input.title)
  for (let attempt = 0; ; attempt++) {
    const slug = attempt === 0 ? baseSlug : `${baseSlug}-${randomSuffix()}`
    try {
      await env.DB.prepare(
        `INSERT INTO artifacts (id, slug, title, description, created_by, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6)`
      )
        .bind(id, slug, input.title, input.description, input.createdBy, now)
        .run()
      return id
    } catch (err) {
      if (!isUniqueViolation(err) || attempt >= 3) throw err
    }
  }
}

/** Drop an artifact that never got a version (a failed create). */
export async function deleteUnstoredArtifact(env: Env, id: string): Promise<void> {
  await env.DB.prepare(`DELETE FROM artifacts WHERE id = ?1 AND current_rev_id IS NULL`)
    .bind(id)
    .run()
}

export async function patchArtifact(
  env: Env,
  id: string,
  patch: { title?: string; description?: string }
): Promise<void> {
  const update = buildPatchUpdate(
    'artifacts',
    { title: patch.title, description: patch.description },
    id,
    { andWhere: 'deleted_at IS NULL' }
  )
  if (!update) return
  await env.DB.prepare(update.sql)
    .bind(...update.binds)
    .run()
}

export async function softDeleteArtifact(env: Env, id: string): Promise<void> {
  await env.DB.prepare(`UPDATE artifacts SET deleted_at = ?1 WHERE id = ?2`)
    .bind(nowSeconds(), id)
    .run()
}

/** Deleted before the given time (unix seconds), longest ago first. */
export async function listDeletedArtifactIds(
  env: Env,
  before: number,
  limit: number
): Promise<string[]> {
  const res = await env.DB.prepare(
    `SELECT id FROM artifacts WHERE deleted_at < ?1 ORDER BY deleted_at LIMIT ?2`
  )
    .bind(before, limit)
    .all<{ id: string }>()
  return (res.results ?? []).map((r) => r.id)
}

/** Remove the row for good; its versions and tags cascade. Only once deleted. */
export async function purgeArtifactRow(env: Env, id: string, before: number): Promise<void> {
  await env.DB.prepare(`DELETE FROM artifacts WHERE id = ?1 AND deleted_at < ?2`)
    .bind(id, before)
    .run()
}

// ----- search index --------------------------------------------------------

/** What the search index should hold for an artifact, deleted ones included. */
export interface ArtifactIndexState {
  id: string
  title: string
  description: string
  current_rev_id: string | null
  /** Vectors that may exist for it. */
  chunk_count: number
  /** 1 when shared with the organization and not deleted. */
  searchable: number
}

const SEARCHABLE = `(visibility = 'org' AND deleted_at IS NULL AND current_rev_id IS NOT NULL)`

export async function getArtifactIndexState(
  env: Env,
  id: string
): Promise<ArtifactIndexState | null> {
  return env.DB.prepare(
    `SELECT id, title, description, current_rev_id, chunk_count, ${SEARCHABLE} AS searchable
     FROM artifacts WHERE id = ?1`
  )
    .bind(id)
    .first<ArtifactIndexState>()
}

export async function setArtifactChunkCount(env: Env, id: string, count: number): Promise<void> {
  await env.DB.prepare(`UPDATE artifacts SET chunk_count = ?1 WHERE id = ?2`).bind(count, id).run()
}

/** Everything a full reindex must visit: to index, or to clear out. */
export async function listArtifactIdsToReindex(env: Env): Promise<string[]> {
  const res = await env.DB.prepare(
    `SELECT id FROM artifacts WHERE ${SEARCHABLE} OR chunk_count > 0`
  ).all<{ id: string }>()
  return (res.results ?? []).map((r) => r.id)
}

export interface ArtifactRef {
  id: string
  slug: string
  title: string
  current_rev_id: string
}

/** Of these ids, the artifacts that anyone signed in may find by searching. */
export async function searchableArtifacts(
  env: Env,
  ids: string[]
): Promise<Map<string, ArtifactRef>> {
  if (ids.length === 0) return new Map()
  // One JSON bind: D1 allows 100 parameters, and a search can yield more ids.
  const res = await env.DB.prepare(
    `SELECT id, slug, title, current_rev_id FROM artifacts
     WHERE ${SEARCHABLE} AND id IN (SELECT value FROM json_each(?1))`
  )
    .bind(JSON.stringify(ids))
    .all<ArtifactRef>()
  return new Map((res.results ?? []).map((r) => [r.id, r]))
}

// ----- tags ----------------------------------------------------------------

export async function replaceArtifactTags(env: Env, id: string, tags: DocTags): Promise<void> {
  const pairs: [TagKind, string][] = [
    ...tags.teams.map((v): [TagKind, string] => ['team', v]),
    ...tags.products.map((v): [TagKind, string] => ['product', v]),
    ...tags.tags.map((v): [TagKind, string] => ['tag', v])
  ]
  await env.DB.batch([
    env.DB.prepare(`DELETE FROM artifact_tags WHERE artifact_id = ?1`).bind(id),
    ...pairs.map(([kind, value]) =>
      env.DB.prepare(
        `INSERT INTO artifact_tags (artifact_id, tag_kind, tag_value) VALUES (?1, ?2, ?3)
         ON CONFLICT DO NOTHING`
      ).bind(id, kind, value)
    )
  ])
}

export function parseArtifactTags(tagsJson: string): DocTags {
  const pairs = JSON.parse(tagsJson) as [TagKind, string][]
  const of = (kind: TagKind) => pairs.filter(([k]) => k === kind).map(([, v]) => v)
  return { teams: of('team'), products: of('product'), tags: of('tag') }
}

// ----- revisions -----------------------------------------------------------

export async function insertPendingArtifactRevision(
  env: Env,
  input: {
    id: string
    artifactId: string
    authorId: string
    byteSize: number
    contentHash: string
  }
): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO artifact_revisions
       (id, artifact_id, author_id, byte_size, content_hash, created_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6)`
  )
    .bind(
      input.id,
      input.artifactId,
      input.authorId,
      input.byteSize,
      input.contentHash,
      nowSeconds()
    )
    .run()
}

export async function deletePendingArtifactRevision(env: Env, id: string): Promise<void> {
  await env.DB.prepare(`DELETE FROM artifact_revisions WHERE id = ?1 AND stored_at IS NULL`)
    .bind(id)
    .run()
}

/** The R2 object exists: mark the version stored and serve it. */
export async function commitArtifactRevision(
  env: Env,
  artifactId: string,
  revisionId: string
): Promise<void> {
  await env.DB.batch([
    env.DB.prepare(`UPDATE artifact_revisions SET stored_at = ?1 WHERE id = ?2`).bind(
      nowSeconds(),
      revisionId
    ),
    pointAt(env, artifactId, revisionId)
  ])
}

/** Serve an earlier stored version again. */
export async function setCurrentArtifactRevision(
  env: Env,
  artifactId: string,
  revisionId: string
): Promise<void> {
  await pointAt(env, artifactId, revisionId).run()
}

function pointAt(env: Env, artifactId: string, revisionId: string): D1PreparedStatement {
  return env.DB.prepare(
    `UPDATE artifacts SET current_rev_id = ?1, updated_at = ?2 WHERE id = ?3`
  ).bind(revisionId, nowSeconds(), artifactId)
}

export async function listArtifactRevisions(
  env: Env,
  artifactId: string
): Promise<ArtifactRevisionRow[]> {
  const res = await env.DB.prepare(
    `SELECT r.id, r.author_id, u.email AS author_email, u.name AS author_name,
            r.byte_size, r.content_hash, r.created_at
     FROM artifact_revisions r LEFT JOIN users u ON u.id = r.author_id
     WHERE r.artifact_id = ?1 AND r.stored_at IS NOT NULL
     ORDER BY r.created_at DESC, r.rowid DESC`
  )
    .bind(artifactId)
    .all<ArtifactRevisionRow>()
  return res.results ?? []
}

export async function hasStoredArtifactRevision(
  env: Env,
  artifactId: string,
  revisionId: string
): Promise<boolean> {
  const row = await env.DB.prepare(
    `SELECT 1 FROM artifact_revisions
     WHERE id = ?1 AND artifact_id = ?2 AND stored_at IS NOT NULL`
  )
    .bind(revisionId, artifactId)
    .first()
  return row !== null
}
