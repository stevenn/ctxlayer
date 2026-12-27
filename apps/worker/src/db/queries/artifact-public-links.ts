/**
 * D1 queries for `artifact_public_links`. Nothing here gates access: whether the
 * deployment has public links, and who may change one, is for the callers
 * (artifacts/public-links.ts).
 */

import type { Env } from '../../env'
import { newId } from './util'

export interface PublicLinkRow {
  id: string
  artifact_id: string
  revision_id: string
  /** The page's title when it was last pointed at a version. */
  title: string
  /** When the version it shows was published. */
  revision_created_at: number
}

const nowSeconds = () => Math.floor(Date.now() / 1000)

const SELECT_LINK = `
  SELECT l.id, l.artifact_id, l.revision_id, l.title, r.created_at AS revision_created_at
  FROM artifact_public_links l JOIN artifact_revisions r ON r.id = l.revision_id`

export async function getPublicLink(env: Env, artifactId: string): Promise<PublicLinkRow | null> {
  return env.DB.prepare(`${SELECT_LINK} WHERE l.artifact_id = ?1`)
    .bind(artifactId)
    .first<PublicLinkRow>()
}

export async function listPublicLinks(env: Env): Promise<PublicLinkRow[]> {
  return (await env.DB.prepare(SELECT_LINK).all<PublicLinkRow>()).results ?? []
}

/**
 * Make a link to this version, or point the existing one at it. The title is
 * copied. Nothing happens for a version that is not a stored one of the artifact, or
 * when `ownerId` no longer owns it.
 */
export async function putPublicLink(
  env: Env,
  input: { artifactId: string; revisionId: string; ownerId: string }
): Promise<PublicLinkRow | null> {
  const res = await env.DB.prepare(
    `INSERT INTO artifact_public_links
       (id, artifact_id, revision_id, title, created_by, created_at, updated_at)
     SELECT ?1, a.id, r.id, a.title, ?4, ?5, ?5
     FROM artifacts a JOIN artifact_revisions r ON r.artifact_id = a.id
     WHERE a.id = ?2 AND a.created_by = ?4 AND a.deleted_at IS NULL
       AND r.id = ?3 AND r.stored_at IS NOT NULL
     ON CONFLICT (artifact_id) DO UPDATE SET
       revision_id = excluded.revision_id, title = excluded.title,
       updated_at = excluded.updated_at`
  )
    .bind(newId(), input.artifactId, input.revisionId, input.ownerId, nowSeconds())
    .run()
  return (res.meta.changes ?? 0) > 0 ? getPublicLink(env, input.artifactId) : null
}

/** Returns whether there was one. */
export async function deletePublicLink(env: Env, artifactId: string): Promise<boolean> {
  const res = await env.DB.prepare(`DELETE FROM artifact_public_links WHERE artifact_id = ?1`)
    .bind(artifactId)
    .run()
  return (res.meta.changes ?? 0) > 0
}

export interface PublicPage {
  artifact_id: string
  revision_id: string
  title: string
}

/** What a visitor of this link gets. Only while its owner has an active account. */
export async function getPublicPage(env: Env, linkId: string): Promise<PublicPage | null> {
  return env.DB.prepare(
    `SELECT l.artifact_id, l.revision_id, l.title
     FROM artifact_public_links l
     JOIN artifacts a ON a.id = l.artifact_id AND a.deleted_at IS NULL
     JOIN users u ON u.id = a.created_by AND u.status = 'active'
     WHERE l.id = ?1`
  )
    .bind(linkId)
    .first<PublicPage>()
}
