/**
 * D1 queries for the git-mirror tables (`git_sources`,
 * `git_connection_visibility`, `git_shared_credentials`,
 * `git_user_credentials`, `git_pull_requests`) plus the git-origin
 * columns on `documents`. Visibility hangs off the CONNECTION, not the
 * repo — `git_source_visibility` was replaced in migration 0030.
 *
 * Mirrors the shapes in `db/queries/upstreams.ts`: additive visibility
 * rules, credential rows storing raw AES-GCM ciphertext (seal/open lives
 * in `crypto/aead.ts`), and a composed admin-row hydrator. Route handlers
 * stay SQL-free.
 *
 * AUTHORITY RULE: the repo row's `read_strategy` / `write_strategy` /
 * `base_url` are authoritative for THIS repo's behaviour (sync, token
 * resolution, write-back, status). The connection carries the attach-time
 * defaults + the OAuth client config — never read strategies from it.
 * See db/queries/git-connections.ts for the same rule from the other side.
 */

import { GIT_OAUTH_CALLBACK_PATH } from '@ctxlayer/shared'
import { publicUrl } from '../../util/public-url'
import type { Env } from '../../env'
import type {
  AdminGitSourceRow,
  GitCredStrategy,
  GitProvider,
  GitSyncInterval,
  GitSyncState,
  GitSyncStatus,
  GitPrState,
  VisibilityRulePayload
} from '@ctxlayer/shared'
import { buildPatchUpdate, newId } from './util'
import { getGitConnectionForSource, oauthPublic, oauthSecretIsSet } from './git-connections'
import { findById as findUserById } from './users'

// ----- git_sources -------------------------------------------------------

export interface GitSourceRow {
  id: string
  slug: string
  display_name: string
  // The connection that owns this repo's auth (provider/base/OAuth/token/
  // visibility). 1:1 with a source today; many repos per connection ahead.
  connection_id: string
  provider: GitProvider
  base_url: string | null
  owner: string
  project: string
  repo: string
  branch: string
  path_prefix: string
  read_strategy: GitCredStrategy
  write_strategy: GitCredStrategy
  folder_root: string
  sync_interval: GitSyncInterval
  product_id: string | null
  enabled: number
  last_synced_at: number | null
  last_sync_status: GitSyncStatus | null
  last_sync_error: string | null
  // Whose stored credential the SCHEDULED sync acts with on user_* read
  // strategies (self-designated; null = unattended sync skips this source).
  sync_as_user_id: string | null
  created_by: string | null
  created_at: number
  updated_at: number
}

// Provider, host and credential strategies are the CONNECTION's (migration
// 0054): every reader of a repo row sees them through this join, so there is
// one place that says how a repo authenticates. The same-named columns on
// `git_sources` are leftovers, read only for a row that has no connection
// (which the app never creates) so that such a row still loads.
const SELECT_GIT_SOURCE = `SELECT s.id, s.slug, s.display_name, s.connection_id,
  COALESCE(c.provider, s.provider) AS provider,
  CASE WHEN c.id IS NULL THEN s.base_url ELSE c.base_url END AS base_url,
  s.owner, s.project, s.repo, s.branch, s.path_prefix,
  COALESCE(c.read_strategy, s.read_strategy) AS read_strategy,
  COALESCE(c.write_strategy, s.write_strategy) AS write_strategy,
  s.folder_root, s.sync_interval, s.product_id, s.enabled, s.last_synced_at, s.last_sync_status,
  s.last_sync_error, s.sync_as_user_id, s.created_by, s.created_at, s.updated_at
  FROM git_sources s LEFT JOIN git_connections c ON c.id = s.connection_id`

export async function listGitSources(env: Env): Promise<GitSourceRow[]> {
  const res = await env.DB.prepare(`${SELECT_GIT_SOURCE} ORDER BY s.display_name`).all<GitSourceRow>()
  return res.results ?? []
}

export async function listEnabledGitSources(env: Env): Promise<GitSourceRow[]> {
  const res = await env.DB.prepare(`${SELECT_GIT_SOURCE} WHERE s.enabled = 1`).all<GitSourceRow>()
  return res.results ?? []
}

/**
 * Set (or clear, with null) the designated scheduled-sync identity. The
 * route layer enforces self-designation — this setter is mechanism only.
 */
export async function setGitSyncIdentity(
  env: Env,
  sourceId: string,
  userId: string | null
): Promise<void> {
  const now = Math.floor(Date.now() / 1000)
  await env.DB.prepare(`UPDATE git_sources SET sync_as_user_id = ?2, updated_at = ?3 WHERE id = ?1`)
    .bind(sourceId, userId, now)
    .run()
}

/**
 * Clear every scheduled-sync designation whose designee no longer holds a
 * credential on the repo's connection. Run after any path that removes git
 * credentials (a user disconnecting, an admin revoking, an OAuth client
 * moving): otherwise the cron keeps enqueuing the repo as that user and
 * records `no_read_token` every interval. Returns how many were cleared.
 */
export async function clearDanglingGitSyncIdentities(env: Env): Promise<number> {
  const now = Math.floor(Date.now() / 1000)
  const res = await env.DB.prepare(
    `UPDATE git_sources SET sync_as_user_id = NULL, updated_at = ?1
      WHERE sync_as_user_id IS NOT NULL
        AND NOT EXISTS (
          SELECT 1 FROM git_user_credentials c
           WHERE c.connection_id = git_sources.connection_id
             AND c.user_id = git_sources.sync_as_user_id)`
  )
    .bind(now)
    .run()
  return res.meta?.changes ?? 0
}

export async function getGitSourceById(env: Env, id: string): Promise<GitSourceRow | null> {
  const row = await env.DB.prepare(`${SELECT_GIT_SOURCE} WHERE s.id = ?1`)
    .bind(id)
    .first<GitSourceRow>()
  return row ?? null
}

/**
 * Any one repo of a connection. Credentials are stored per connection but
 * resolved through a repo row, so connection-level work (listing what the
 * token can reach) borrows one. Null only for a connection with no repos,
 * which the app never leaves behind.
 */
export async function getAnyGitSourceOfConnection(
  env: Env,
  connectionId: string
): Promise<GitSourceRow | null> {
  return (
    (await env.DB.prepare(`${SELECT_GIT_SOURCE} WHERE s.connection_id = ?1 ORDER BY s.created_at LIMIT 1`)
      .bind(connectionId)
      .first<GitSourceRow>()) ?? null
  )
}

export interface CreateGitSourceInput {
  slug: string
  displayName: string
  provider: GitProvider
  baseUrl?: string | null
  owner?: string
  project?: string
  repo: string
  /** Blank ⇒ auto-detect the repo's default branch on first sync. */
  branch?: string
  /** Attach to an existing connection (share its auth); omit to create one. */
  connectionId?: string
  pathPrefix?: string
  productId?: string | null
  readStrategy?: GitCredStrategy
  writeStrategy?: GitCredStrategy
  folderRoot?: string
  syncInterval?: GitSyncInterval
  enabled?: boolean
  createdBy: string
}

export async function createGitSource(
  env: Env,
  input: CreateGitSourceInput
): Promise<GitSourceRow> {
  const id = newId()
  // A new source also gets its own connection (auth holder), 1:1 for now —
  // Phase 2 will let `connectionId` be supplied to add a repo to an existing
  // connection. Deterministic conn id keyed off the source id.
  const connectionId = input.connectionId ?? `conn_${id}`
  const now = Math.floor(Date.now() / 1000)
  const stmts: D1PreparedStatement[] = []
  if (!input.connectionId) {
    const connSlug = input.slug.startsWith('repo-') ? `conn-${input.slug.slice(5)}` : `conn-${input.slug}`
    stmts.push(
      env.DB.prepare(
        `INSERT INTO git_connections
           (id, slug, display_name, provider, base_url, read_strategy, write_strategy,
            auth_config, created_by, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, NULL, ?8, ?9, ?9)`
      ).bind(
        connectionId,
        connSlug,
        input.displayName,
        input.provider,
        input.baseUrl ?? null,
        input.readStrategy ?? 'shared_bearer',
        input.writeStrategy ?? 'user_bearer',
        input.createdBy,
        now
      )
    )
  }
  stmts.push(
    env.DB.prepare(
      `INSERT INTO git_sources
         (id, slug, display_name, connection_id, provider, base_url, owner, project, repo, branch,
          path_prefix, read_strategy, write_strategy, folder_root, sync_interval, enabled,
          product_id, created_by, created_at, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?19)`
    ).bind(
      id,
      input.slug,
      input.displayName,
      connectionId,
      input.provider,
      input.baseUrl ?? null,
      input.owner ?? '',
      input.project ?? '',
      input.repo,
      input.branch ?? '',
      input.pathPrefix ?? '',
      input.readStrategy ?? 'shared_bearer',
      input.writeStrategy ?? 'user_bearer',
      input.folderRoot ?? '',
      input.syncInterval ?? 'daily',
      input.enabled === false ? 0 : 1,
      input.productId ?? null,
      input.createdBy,
      now
    )
  )
  await env.DB.batch(stmts)
  const row = await getGitSourceById(env, id)
  if (!row) throw new Error('git_source_insert_lost')
  return row
}

export interface PatchGitSourceInput {
  displayName?: string
  owner?: string
  project?: string
  repo?: string
  branch?: string
  pathPrefix?: string
  productId?: string | null
  folderRoot?: string
  syncInterval?: GitSyncInterval
  enabled?: boolean
}

export async function patchGitSource(
  env: Env,
  id: string,
  patch: PatchGitSourceInput
): Promise<void> {
  const update = buildPatchUpdate(
    'git_sources',
    {
      display_name: patch.displayName,
      owner: patch.owner,
      project: patch.project,
      repo: patch.repo,
      branch: patch.branch,
      path_prefix: patch.pathPrefix,
      product_id: patch.productId,
      folder_root: patch.folderRoot,
      sync_interval: patch.syncInterval,
      enabled: patch.enabled === undefined ? undefined : patch.enabled ? 1 : 0
    },
    id
  )
  if (!update) return
  await env.DB.prepare(update.sql)
    .bind(...update.binds)
    .run()
}

export async function deleteGitSource(env: Env, id: string): Promise<void> {
  // Delete the repo row (CASCADE drops its PR rows and SET-NULLs
  // documents.git_source_id — synced docs survive as ordinary docs), then
  // the owning connection ONLY when that was its last repo. The connection
  // holds the credentials + visibility every sibling repo shares; deleting
  // it with the first repo took the siblings down too.
  const row = await env.DB.prepare(`SELECT connection_id FROM git_sources WHERE id = ?1`)
    .bind(id)
    .first<{ connection_id: string }>()
  if (!row) return
  await env.DB.batch([
    env.DB.prepare(`DELETE FROM git_sources WHERE id = ?1`).bind(id),
    env.DB.prepare(
      `DELETE FROM git_connections
        WHERE id = ?1 AND NOT EXISTS (SELECT 1 FROM git_sources WHERE connection_id = ?1)`
    ).bind(row.connection_id)
  ])
}

export async function recordSyncResult(
  env: Env,
  id: string,
  status: GitSyncStatus,
  error: string | null
): Promise<void> {
  const now = Math.floor(Date.now() / 1000)
  await env.DB.prepare(
    `UPDATE git_sources
     SET last_synced_at = ?1, last_sync_status = ?2, last_sync_error = ?3, updated_at = ?1
     WHERE id = ?4`
  )
    .bind(now, status, error, id)
    .run()
}

// ----- visibility (per-connection) ---------------------------------------

interface VisibilityRow {
  scope_kind: 'everyone' | 'team' | 'product'
  scope_id: string
}

// Visibility now lives on the CONNECTION; we resolve a source's connection via
// subquery so callers keep passing a source id. CONN_OF(?n) inlines that.
const CONN_OF = (p: string) => `(SELECT connection_id FROM git_sources WHERE id = ${p})`

async function listVisibilityForGitSource(
  env: Env,
  gitSourceId: string
): Promise<VisibilityRulePayload[]> {
  const res = await env.DB.prepare(
    `SELECT scope_kind, scope_id FROM git_connection_visibility WHERE connection_id = ${CONN_OF('?1')}`
  )
    .bind(gitSourceId)
    .all<VisibilityRow>()
  return (res.results ?? []).map((r) => ({
    scopeKind: r.scope_kind,
    scopeId: r.scope_kind === 'everyone' ? null : r.scope_id
  }))
}

export type GitSourceAccessResult =
  | { ok: true; source: GitSourceRow }
  | { ok: false; reason: 'not_found' | 'forbidden' }

/**
 * The one home for the user-facing git-source gate: fetch + the
 * admin-or-visibility check, preserving the existing response split
 * (404 for a nonexistent id, 403 for an ungranted one — the SPA's
 * connect drawer distinguishes them). Every user-facing route that
 * resolves a git source by id goes through this, so the gate can't be
 * hand-rolled subtly differently per endpoint.
 */
export async function getGitSourceIfVisible(
  env: Env,
  id: string,
  actor: { userId: string; role: string }
): Promise<GitSourceAccessResult> {
  const source = await getGitSourceById(env, id)
  if (!source) return { ok: false, reason: 'not_found' }
  const allowed =
    actor.role === 'admin' || (await isGitSourceVisibleToUser(env, source.id, actor.userId))
  if (!allowed) return { ok: false, reason: 'forbidden' }
  return { ok: true, source }
}

export async function isGitSourceVisibleToUser(
  env: Env,
  gitSourceId: string,
  userId: string
): Promise<boolean> {
  const row = await env.DB.prepare(
    `WITH user_teams AS (SELECT team_id FROM team_members WHERE user_id = ?2),
          user_products AS (
            SELECT DISTINCT tp.product_id FROM team_products tp
            JOIN user_teams ut ON ut.team_id = tp.team_id
          )
     SELECT 1 AS one FROM git_connection_visibility v
     WHERE v.connection_id = ${CONN_OF('?1')} AND (
       v.scope_kind = 'everyone'
       OR (v.scope_kind = 'team'    AND v.scope_id IN (SELECT team_id FROM user_teams))
       OR (v.scope_kind = 'product' AND v.scope_id IN (SELECT product_id FROM user_products))
     ) LIMIT 1`
  )
    .bind(gitSourceId, userId)
    .first<{ one: number }>()
  return row !== null
}

// ----- credentials (shared + per-user) -----------------------------------

export interface GitSharedCredentialRow {
  connection_id: string
  kind: 'bearer'
  ciphertext: Uint8Array
  iv: Uint8Array
  key_version: number
  created_by: string | null
  created_at: number
  updated_at: number
}

export async function getGitSharedCredential(
  env: Env,
  gitSourceId: string
): Promise<GitSharedCredentialRow | null> {
  const row = await env.DB.prepare(
    `SELECT connection_id, kind, ciphertext, iv, key_version, created_by, created_at, updated_at
     FROM git_shared_credentials WHERE connection_id = ${CONN_OF('?1')}`
  )
    .bind(gitSourceId)
    .first<GitSharedCredentialRow>()
  if (!row) return null
  row.ciphertext = toUint8Array(row.ciphertext)
  row.iv = toUint8Array(row.iv)
  return row
}

async function hasGitSharedCredential(env: Env, gitSourceId: string): Promise<boolean> {
  const row = await env.DB.prepare(
    `SELECT 1 AS one FROM git_shared_credentials WHERE connection_id = ${CONN_OF('?1')}`
  )
    .bind(gitSourceId)
    .first<{ one: number }>()
  return row !== null
}

export interface SealedInput {
  ciphertext: Uint8Array
  iv: Uint8Array
  keyVersion: number
}

export interface GitUserCredentialRow {
  user_id: string
  connection_id: string
  kind: 'bearer' | 'oauth'
  ciphertext: Uint8Array
  iv: Uint8Array
  key_version: number
  created_at: number
  updated_at: number
}

export async function getGitUserCredential(
  env: Env,
  userId: string,
  gitSourceId: string
): Promise<GitUserCredentialRow | null> {
  const row = await env.DB.prepare(
    `SELECT user_id, connection_id, kind, ciphertext, iv, key_version, created_at, updated_at
     FROM git_user_credentials WHERE user_id = ?1 AND connection_id = ${CONN_OF('?2')}`
  )
    .bind(userId, gitSourceId)
    .first<GitUserCredentialRow>()
  if (!row) return null
  row.ciphertext = toUint8Array(row.ciphertext)
  row.iv = toUint8Array(row.iv)
  return row
}

export async function hasGitUserCredential(
  env: Env,
  userId: string,
  gitSourceId: string
): Promise<boolean> {
  const row = await env.DB.prepare(
    `SELECT 1 AS one FROM git_user_credentials WHERE user_id = ?1 AND connection_id = ${CONN_OF('?2')}`
  )
    .bind(userId, gitSourceId)
    .first<{ one: number }>()
  return row !== null
}

export async function upsertGitUserCredential(
  env: Env,
  userId: string,
  gitSourceId: string,
  input: SealedInput & { kind: 'bearer' | 'oauth' }
): Promise<void> {
  const now = Math.floor(Date.now() / 1000)
  await env.DB.prepare(
    `INSERT INTO git_user_credentials
       (user_id, connection_id, kind, ciphertext, iv, key_version, created_at, updated_at)
     VALUES (?1, ${CONN_OF('?2')}, ?3, ?4, ?5, ?6, ?7, ?7)
     ON CONFLICT (user_id, connection_id) DO UPDATE SET
       kind = excluded.kind, ciphertext = excluded.ciphertext, iv = excluded.iv,
       key_version = excluded.key_version, updated_at = excluded.updated_at`
  )
    .bind(userId, gitSourceId, input.kind, input.ciphertext, input.iv, input.keyVersion, now)
    .run()
}

/**
 * Drop every user's OAuth token bundle on a connection (PATs stay). For when
 * the connection's OAuth client moves to another token endpoint: the refresh
 * tokens were issued by the old one and must not be posted to the new.
 */
export async function deleteGitOAuthCredentialsForConnection(
  env: Env,
  connectionId: string
): Promise<number> {
  const res = await env.DB.prepare(
    `DELETE FROM git_user_credentials WHERE connection_id = ?1 AND kind = 'oauth'`
  )
    .bind(connectionId)
    .run()
  return res.meta?.changes ?? 0
}

/**
 * Single-flight guard for a git OAuth refresh — same compare-and-set lease as
 * `acquireRefreshLease` on upstream credentials (see upstream/oauth-refresh.ts
 * for why: a scheduled sync, a write-back and a status poll can all hit the
 * same near-expiry token, and a rotating refresh token spent twice gets the
 * whole grant revoked).
 */
export async function acquireGitRefreshLease(
  env: Env,
  userId: string,
  gitSourceId: string,
  ttlSeconds: number
): Promise<boolean> {
  const now = Math.floor(Date.now() / 1000)
  const res = await env.DB.prepare(
    `UPDATE git_user_credentials SET refresh_lock_until = ?3
       WHERE user_id = ?1 AND connection_id = ${CONN_OF('?2')}
         AND (refresh_lock_until IS NULL OR refresh_lock_until < ?4)`
  )
    .bind(userId, gitSourceId, now + ttlSeconds, now)
    .run()
  return (res.meta?.changes ?? 0) > 0
}

export async function deleteGitUserCredential(
  env: Env,
  userId: string,
  gitSourceId: string
): Promise<void> {
  await env.DB.prepare(
    `DELETE FROM git_user_credentials WHERE user_id = ?1 AND connection_id = ${CONN_OF('?2')}`
  )
    .bind(userId, gitSourceId)
    .run()
}

// ----- documents git-origin columns --------------------------------------

export interface GitDocOrigin {
  id: string
  git_source_id: string
  git_path: string
  git_blob_sha: string | null
  git_commit_sha: string | null
  git_synced_at: number | null
  git_sync_state: GitSyncState | null
}

export async function getDocGitOrigin(env: Env, docId: string): Promise<GitDocOrigin | null> {
  const row = await env.DB.prepare(
    `SELECT id, git_source_id, git_path, git_blob_sha, git_commit_sha, git_synced_at, git_sync_state
     FROM documents WHERE id = ?1 AND git_source_id IS NOT NULL AND deleted_at IS NULL`
  )
    .bind(docId)
    .first<GitDocOrigin>()
  return row ?? null
}

export interface GitDocPathRow {
  id: string
  git_path: string
  git_blob_sha: string | null
  git_commit_sha: string | null
  git_sync_state: GitSyncState | null
}

/**
 * Every non-deleted doc mirrored from a source, with the fields the sync
 * loop needs to decide skip / conflict / update per tree entry — so a
 * sync run does ONE read here instead of a per-path lookup per file.
 */
export async function listGitDocPaths(env: Env, gitSourceId: string): Promise<GitDocPathRow[]> {
  const res = await env.DB.prepare(
    `SELECT id, git_path, git_blob_sha, git_commit_sha, git_sync_state FROM documents
     WHERE git_source_id = ?1 AND deleted_at IS NULL`
  )
    .bind(gitSourceId)
    .all<GitDocPathRow>()
  return res.results ?? []
}

async function countGitDocsForSource(env: Env, gitSourceId: string): Promise<number> {
  const row = await env.DB.prepare(
    `SELECT COUNT(*) AS n FROM documents WHERE git_source_id = ?1 AND deleted_at IS NULL`
  )
    .bind(gitSourceId)
    .first<{ n: number }>()
  return row?.n ?? 0
}

export async function markDocGitOrigin(
  env: Env,
  docId: string,
  input: { sourceId: string; path: string; blobSha: string; commitSha: string }
): Promise<void> {
  const now = Math.floor(Date.now() / 1000)
  await env.DB.prepare(
    `UPDATE documents
     SET git_source_id = ?2, git_path = ?3, git_blob_sha = ?4, git_commit_sha = ?5,
         git_synced_at = ?6, git_sync_state = 'clean'
     WHERE id = ?1`
  )
    .bind(docId, input.sourceId, input.path, input.blobSha, input.commitSha, now)
    .run()
}

export async function setDocGitSyncState(
  env: Env,
  docId: string,
  state: GitSyncState
): Promise<void> {
  await env.DB.prepare(`UPDATE documents SET git_sync_state = ?2 WHERE id = ?1`)
    .bind(docId, state)
    .run()
}

/**
 * Flag a git-sourced doc as locally edited after an editor save, so inbound
 * cron sync won't clobber the edit (the guard in git/sync.ts only protects
 * `local_edits` / `pr_open`). Conditional: only a CLEAN git doc flips — a
 * non-git doc (`git_source_id` NULL) or one already in local_edits / pr_open /
 * conflict is left untouched. A cheap no-op for the common non-git save.
 */
export async function markGitDocLocallyEdited(env: Env, docId: string): Promise<void> {
  await env.DB.prepare(
    `UPDATE documents SET git_sync_state = 'local_edits'
       WHERE id = ?1 AND git_source_id IS NOT NULL AND git_sync_state = 'clean'`
  )
    .bind(docId)
    .run()
}

// ----- git_pull_requests -------------------------------------------------

export interface GitPrRow {
  id: string
  git_source_id: string
  doc_id: string
  branch_name: string
  provider_pr_id: string
  url: string
  state: GitPrState
  opened_by: string | null
  base_commit_sha: string | null
  created_at: number
  updated_at: number
}

const SELECT_PR = `SELECT id, git_source_id, doc_id, branch_name, provider_pr_id, url, state,
  opened_by, base_commit_sha, created_at, updated_at FROM git_pull_requests`

export async function getOpenPrForDoc(env: Env, docId: string): Promise<GitPrRow | null> {
  const row = await env.DB.prepare(`${SELECT_PR} WHERE doc_id = ?1 AND state = 'open'`)
    .bind(docId)
    .first<GitPrRow>()
  return row ?? null
}

export async function getLatestPrForDoc(env: Env, docId: string): Promise<GitPrRow | null> {
  const row = await env.DB.prepare(
    `${SELECT_PR} WHERE doc_id = ?1 ORDER BY created_at DESC LIMIT 1`
  )
    .bind(docId)
    .first<GitPrRow>()
  return row ?? null
}

export async function insertGitPr(
  env: Env,
  input: {
    gitSourceId: string
    docId: string
    branchName: string
    providerPrId: string
    url: string
    openedBy: string | null
    baseCommitSha: string | null
  }
): Promise<GitPrRow> {
  const id = newId()
  const now = Math.floor(Date.now() / 1000)
  await env.DB.prepare(
    `INSERT INTO git_pull_requests
       (id, git_source_id, doc_id, branch_name, provider_pr_id, url, state, opened_by,
        base_commit_sha, created_at, updated_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'open', ?7, ?8, ?9, ?9)`
  )
    .bind(
      id,
      input.gitSourceId,
      input.docId,
      input.branchName,
      input.providerPrId,
      input.url,
      input.openedBy,
      input.baseCommitSha,
      now
    )
    .run()
  const row = await env.DB.prepare(`${SELECT_PR} WHERE id = ?1`).bind(id).first<GitPrRow>()
  if (!row) throw new Error('git_pr_insert_lost')
  return row
}

export async function updateGitPrState(env: Env, id: string, state: GitPrState): Promise<void> {
  await env.DB.prepare(`UPDATE git_pull_requests SET state = ?2, updated_at = ?3 WHERE id = ?1`)
    .bind(id, state, Math.floor(Date.now() / 1000))
    .run()
}

// ----- composition for the admin row -------------------------------------

export async function gitAdminRowFor(
  env: Env,
  gitSourceId: string,
  callerUserId: string
): Promise<AdminGitSourceRow | null> {
  const row = await getGitSourceById(env, gitSourceId)
  if (!row) return null
  const [visibility, docCount, sharedConfigured, userConnected, connection, syncAsUserRow] =
    await Promise.all([
      listVisibilityForGitSource(env, gitSourceId),
      countGitDocsForSource(env, gitSourceId),
      hasGitSharedCredential(env, gitSourceId),
      hasGitUserCredential(env, callerUserId, gitSourceId),
      getGitConnectionForSource(env, gitSourceId),
      row.sync_as_user_id ? findUserById(env, row.sync_as_user_id) : Promise.resolve(null)
    ])
  // OAuth client config lives on the connection (shared across its repos).
  const authConfig = connection?.auth_config ?? null
  return {
    id: row.id,
    slug: row.slug,
    displayName: row.display_name,
    connectionId: row.connection_id,
    connectionName: connection?.display_name ?? '',
    provider: row.provider,
    baseUrl: row.base_url,
    owner: row.owner,
    project: row.project,
    repo: row.repo,
    branch: row.branch,
    pathPrefix: row.path_prefix,
    readStrategy: row.read_strategy,
    writeStrategy: row.write_strategy,
    folderRoot: row.folder_root,
    syncInterval: row.sync_interval,
    productId: row.product_id,
    enabled: row.enabled === 1,
    visibility,
    lastSyncedAt: row.last_synced_at,
    lastSyncStatus: row.last_sync_status,
    lastSyncError: row.last_sync_error,
    // Designated scheduled-sync identity (email for display; the id lets the
    // SPA tell "me" from "someone else"). Stale designations (deleted user)
    // read as null here; the enqueue gate skips them too.
    syncAsUser: syncAsUserRow ? { userId: syncAsUserRow.id, email: syncAsUserRow.email } : null,
    docCount,
    sharedCredentialConfigured: sharedConfigured,
    oauth: oauthPublic(authConfig),
    clientSecretConfigured: oauthSecretIsSet(authConfig),
    oauthRedirectUri: publicUrl(env, GIT_OAUTH_CALLBACK_PATH),
    currentUserConnected: userConnected,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  }
}

// ----- helpers -----------------------------------------------------------

function toUint8Array(v: unknown): Uint8Array {
  if (v instanceof Uint8Array) return v
  if (v instanceof ArrayBuffer) return new Uint8Array(v)
  if (Array.isArray(v)) return new Uint8Array(v)
  return new Uint8Array(v as ArrayLike<number>)
}

