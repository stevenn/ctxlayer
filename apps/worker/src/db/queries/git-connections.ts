/**
 * D1 queries for `git_connections` — the auth/identity holder a git REPO
 * (`git_sources` row) hangs under. A connection owns the provider/base_url,
 * the default credential strategies, the static-OAuth client config, and (via
 * connection_id) the shared token + per-user tokens + visibility grants. Many
 * repos can share one connection (configure auth once). See migration 0030 +
 * [[project-git-connection-repo-split]].
 *
 * AUTHORITY RULE (migration 0054): this row is the ONE place that says how
 * its repos authenticate — provider, base URL, read/write strategy, OAuth
 * client, shared token, visibility. The repo query joins it; the same-named
 * columns on `git_sources` are unread leftovers. The scheduled-sync identity
 * stays per repo: it is one person's consent for one repo.
 *
 * Route handlers stay SQL-free; this module is sibling to git-sources.ts and
 * must NOT import it (no cycles).
 */

import { GIT_OAUTH_CALLBACK_PATH, GitDiscoveryFailure } from '@ctxlayer/shared'
import type {
  AdminGitConnectionRow,
  GitCredStrategy,
  GitOAuthPublic,
  GitProvider,
  GitSyncStatus,
  VisibilityRulePayload
} from '@ctxlayer/shared'
import type { Env } from '../../env'
import { publicUrl } from '../../util/public-url'
import { listNewDiscoveredRepos } from './git-discovery'
import { buildPatchUpdate } from './util'

export interface GitConnectionRow {
  id: string
  slug: string
  display_name: string
  provider: GitProvider
  base_url: string | null
  read_strategy: GitCredStrategy
  write_strategy: GitCredStrategy
  // Static-OAuth client config JSON ({ oauth: {...} }), or NULL for PAT-only.
  auth_config: string | null
  // Repo discovery (migration 0055): the one account it is limited to,
  // whether the hourly job runs, and the last stored run.
  org_scope: string
  discover_new: number
  discovered_at: number | null
  discovery_error: string | null
  created_by: string | null
  created_at: number
  updated_at: number
}

const SELECT_CONN = `SELECT id, slug, display_name, provider, base_url, read_strategy,
  write_strategy, auth_config, org_scope, discover_new, discovered_at, discovery_error,
  created_by, created_at, updated_at
  FROM git_connections`

export async function getGitConnectionById(env: Env, id: string): Promise<GitConnectionRow | null> {
  return (
    (await env.DB.prepare(`${SELECT_CONN} WHERE id = ?1`).bind(id).first<GitConnectionRow>()) ?? null
  )
}

/** The connection that owns a repo (git_sources row), resolved by source id. */
export async function getGitConnectionForSource(
  env: Env,
  sourceId: string
): Promise<GitConnectionRow | null> {
  return (
    (await env.DB.prepare(
      `${SELECT_CONN} WHERE id = (SELECT connection_id FROM git_sources WHERE id = ?1)`
    )
      .bind(sourceId)
      .first<GitConnectionRow>()) ?? null
  )
}

/** Set (or clear, with null) the static-OAuth client config JSON on a connection. */
export async function setGitConnectionAuthConfig(
  env: Env,
  connectionId: string,
  json: string | null
): Promise<void> {
  const now = Math.floor(Date.now() / 1000)
  await env.DB.prepare(`UPDATE git_connections SET auth_config = ?2, updated_at = ?3 WHERE id = ?1`)
    .bind(connectionId, json, now)
    .run()
}

export async function listGitConnections(env: Env): Promise<GitConnectionRow[]> {
  const res = await env.DB.prepare(`${SELECT_CONN} ORDER BY display_name`).all<GitConnectionRow>()
  return res.results ?? []
}

export interface CreateGitConnectionInput {
  slug: string
  displayName: string
  provider: GitProvider
  baseUrl?: string | null
  readStrategy?: GitCredStrategy
  writeStrategy?: GitCredStrategy
  orgScope?: string
  createdBy: string
}

/** A connection with no repositories yet. Throws on a taken slug. */
export async function createGitConnection(
  env: Env,
  input: CreateGitConnectionInput
): Promise<GitConnectionRow> {
  const id = `conn_${crypto.randomUUID().replace(/-/g, '')}`
  const now = Math.floor(Date.now() / 1000)
  await env.DB.prepare(
    `INSERT INTO git_connections
       (id, slug, display_name, provider, base_url, read_strategy, write_strategy,
        auth_config, org_scope, created_by, created_at, updated_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, NULL, ?8, ?9, ?10, ?10)`
  )
    .bind(
      id,
      input.slug,
      input.displayName,
      input.provider,
      input.baseUrl ?? null,
      input.readStrategy ?? 'shared_bearer',
      input.writeStrategy ?? 'user_bearer',
      input.orgScope ?? '',
      input.createdBy,
      now
    )
    .run()
  const row = await getGitConnectionById(env, id)
  if (!row) throw new Error('git_connection_insert_lost')
  return row
}

/**
 * Delete a connection and everything that hangs under it (CASCADE): its
 * repos, the shared token, every person's token, the access rules and what
 * discovery remembered. Docs mirrored from its repos stay as ordinary docs
 * (`documents.git_source_id` is SET NULL).
 */
export async function deleteGitConnection(env: Env, id: string): Promise<void> {
  await env.DB.prepare(`DELETE FROM git_connections WHERE id = ?1`).bind(id).run()
}

export interface PatchGitConnectionInput {
  displayName?: string
  readStrategy?: GitCredStrategy
  writeStrategy?: GitCredStrategy
  orgScope?: string
  discoverNewRepos?: boolean
}

export async function patchGitConnection(
  env: Env,
  id: string,
  patch: PatchGitConnectionInput
): Promise<void> {
  const update = buildPatchUpdate(
    'git_connections',
    {
      display_name: patch.displayName,
      read_strategy: patch.readStrategy,
      write_strategy: patch.writeStrategy,
      org_scope: patch.orgScope,
      discover_new: patch.discoverNewRepos === undefined ? undefined : patch.discoverNewRepos ? 1 : 0
    },
    id
  )
  if (!update) return
  await env.DB.prepare(update.sql)
    .bind(...update.binds)
    .run()
}

// ----- visibility ---------------------------------------------------------

async function listGitConnectionVisibility(
  env: Env,
  connectionId: string
): Promise<VisibilityRulePayload[]> {
  const res = await env.DB.prepare(
    `SELECT scope_kind, scope_id FROM git_connection_visibility WHERE connection_id = ?1`
  )
    .bind(connectionId)
    .all<{ scope_kind: 'everyone' | 'team' | 'product'; scope_id: string }>()
  return (res.results ?? []).map((r) => ({
    scopeKind: r.scope_kind,
    scopeId: r.scope_kind === 'everyone' ? null : r.scope_id
  }))
}

export async function replaceGitConnectionVisibility(
  env: Env,
  connectionId: string,
  rules: VisibilityRulePayload[]
): Promise<void> {
  const stmts: D1PreparedStatement[] = [
    env.DB.prepare(`DELETE FROM git_connection_visibility WHERE connection_id = ?1`).bind(
      connectionId
    )
  ]
  for (const r of rules) {
    const scopeId = r.scopeKind === 'everyone' ? '' : (r.scopeId ?? '')
    if (r.scopeKind !== 'everyone' && !scopeId) continue
    stmts.push(
      env.DB.prepare(
        `INSERT INTO git_connection_visibility (connection_id, scope_kind, scope_id)
         VALUES (?1, ?2, ?3)
         ON CONFLICT (connection_id, scope_kind, scope_id) DO NOTHING`
      ).bind(connectionId, r.scopeKind, scopeId)
    )
  }
  await env.DB.batch(stmts)
}

// ----- shared token -------------------------------------------------------

export interface SealedSharedToken {
  ciphertext: Uint8Array
  iv: Uint8Array
  keyVersion: number
  createdBy: string
}

export async function upsertGitConnectionSharedCredential(
  env: Env,
  connectionId: string,
  input: SealedSharedToken
): Promise<void> {
  const now = Math.floor(Date.now() / 1000)
  await env.DB.prepare(
    `INSERT INTO git_shared_credentials
       (connection_id, kind, ciphertext, iv, key_version, created_by, created_at, updated_at)
     VALUES (?1, 'bearer', ?2, ?3, ?4, ?5, ?6, ?6)
     ON CONFLICT (connection_id) DO UPDATE SET
       ciphertext = excluded.ciphertext, iv = excluded.iv,
       key_version = excluded.key_version, created_by = excluded.created_by,
       updated_at = excluded.updated_at`
  )
    .bind(connectionId, input.ciphertext, input.iv, input.keyVersion, input.createdBy, now)
    .run()
}

/** The sealed shared token of a connection, by connection id. */
export async function getGitConnectionSharedCredential(
  env: Env,
  connectionId: string
): Promise<{ ciphertext: Uint8Array; iv: Uint8Array; key_version: number } | null> {
  const row = await env.DB.prepare(
    `SELECT ciphertext, iv, key_version FROM git_shared_credentials WHERE connection_id = ?1`
  )
    .bind(connectionId)
    .first<{ ciphertext: unknown; iv: unknown; key_version: number }>()
  if (!row) return null
  return {
    ciphertext: toUint8Array(row.ciphertext),
    iv: toUint8Array(row.iv),
    key_version: row.key_version
  }
}

function toUint8Array(v: unknown): Uint8Array {
  if (v instanceof Uint8Array) return v
  if (v instanceof ArrayBuffer) return new Uint8Array(v)
  return new Uint8Array(v as ArrayLike<number>)
}

export async function deleteGitConnectionSharedCredential(
  env: Env,
  connectionId: string
): Promise<void> {
  await env.DB.prepare(`DELETE FROM git_shared_credentials WHERE connection_id = ?1`)
    .bind(connectionId)
    .run()
}

async function exists(env: Env, sql: string, ...binds: unknown[]): Promise<boolean> {
  return (await env.DB.prepare(sql).bind(...binds).first<{ one: number }>()) !== null
}

// ----- repos under a connection -------------------------------------------

export interface GitConnectionRepoRow {
  id: string
  slug: string
  display_name: string
  owner: string
  project: string
  repo: string
  enabled: number
  last_synced_at: number | null
  last_sync_status: GitSyncStatus | null
  sync_as_user_id: string | null
  // Email of the designee, or null when there is none or the user is gone.
  sync_as_email: string | null
}

export async function listGitConnectionRepos(
  env: Env,
  connectionId: string
): Promise<GitConnectionRepoRow[]> {
  const res = await env.DB.prepare(
    `SELECT s.id, s.slug, s.display_name, s.owner, s.project, s.repo, s.enabled,
            s.last_synced_at, s.last_sync_status, s.sync_as_user_id, u.email AS sync_as_email
       FROM git_sources s LEFT JOIN users u ON u.id = s.sync_as_user_id
      WHERE s.connection_id = ?1 ORDER BY s.display_name`
  )
    .bind(connectionId)
    .all<GitConnectionRepoRow>()
  return res.results ?? []
}

/**
 * Clear the scheduled-sync designation on every repo of a connection whose
 * designee is someone other than `exceptUserId`, and return what was cleared
 * (for the audit trail). Used when HOW the connection reads changes: a
 * designee agreed to the old way only.
 */
export async function clearOtherGitSyncIdentities(
  env: Env,
  connectionId: string,
  exceptUserId: string
): Promise<{ id: string; slug: string; designee: string }[]> {
  const res = await env.DB.prepare(
    `SELECT id, slug, sync_as_user_id AS designee FROM git_sources
      WHERE connection_id = ?1 AND sync_as_user_id IS NOT NULL AND sync_as_user_id <> ?2`
  )
    .bind(connectionId, exceptUserId)
    .all<{ id: string; slug: string; designee: string }>()
  const cleared = res.results ?? []
  if (cleared.length > 0) {
    const now = Math.floor(Date.now() / 1000)
    await env.DB.prepare(
      `UPDATE git_sources SET sync_as_user_id = NULL, updated_at = ?3
        WHERE connection_id = ?1 AND sync_as_user_id IS NOT NULL AND sync_as_user_id <> ?2`
    )
      .bind(connectionId, exceptUserId, now)
      .run()
  }
  return cleared
}

// ----- composition for the admin row --------------------------------------

export async function gitConnectionAdminRow(
  env: Env,
  connectionId: string,
  callerUserId: string
): Promise<AdminGitConnectionRow | null> {
  const row = await getGitConnectionById(env, connectionId)
  if (!row) return null
  const [visibility, sharedConfigured, userConnected, repos, newRepos] = await Promise.all([
    listGitConnectionVisibility(env, connectionId),
    exists(env, `SELECT 1 AS one FROM git_shared_credentials WHERE connection_id = ?1`, connectionId),
    exists(
      env,
      `SELECT 1 AS one FROM git_user_credentials WHERE user_id = ?1 AND connection_id = ?2`,
      callerUserId,
      connectionId
    ),
    listGitConnectionRepos(env, connectionId),
    listNewDiscoveredRepos(env, connectionId)
  ])
  const lastError = GitDiscoveryFailure.safeParse(row.discovery_error)
  return {
    id: row.id,
    slug: row.slug,
    displayName: row.display_name,
    provider: row.provider,
    baseUrl: row.base_url,
    readStrategy: row.read_strategy,
    writeStrategy: row.write_strategy,
    visibility,
    sharedCredentialConfigured: sharedConfigured,
    oauth: oauthPublic(row.auth_config),
    clientSecretConfigured: oauthSecretIsSet(row.auth_config),
    oauthRedirectUri: publicUrl(env, GIT_OAUTH_CALLBACK_PATH),
    currentUserConnected: userConnected,
    repos: repos.map((r) => ({
      id: r.id,
      slug: r.slug,
      displayName: r.display_name,
      owner: r.owner,
      project: r.project,
      repo: r.repo,
      enabled: r.enabled === 1,
      lastSyncedAt: r.last_synced_at,
      lastSyncStatus: r.last_sync_status,
      syncAsUser:
        r.sync_as_user_id && r.sync_as_email
          ? { userId: r.sync_as_user_id, email: r.sync_as_email }
          : null
    })),
    discovery: {
      orgScope: row.org_scope,
      enabled: row.discover_new === 1,
      lastRunAt: row.discovered_at,
      lastError: lastError.success ? lastError.data : null,
      newRepos: newRepos.map((r) => ({
        owner: r.owner,
        project: r.project,
        repo: r.repo,
        defaultBranch: r.default_branch,
        firstSeenAt: r.first_seen_at
      }))
    },
    createdAt: row.created_at,
    updatedAt: row.updated_at
  }
}

/** Non-secret view of the static-OAuth config (clientId + URLs + scopes), or null. */
export function oauthPublic(authConfig: string | null): GitOAuthPublic | null {
  const o = parseOauthBlock(authConfig)
  const clientId = typeof o?.clientId === 'string' ? o.clientId : ''
  const authorizeUrl = typeof o?.authorizeUrl === 'string' ? o.authorizeUrl : ''
  const tokenUrl = typeof o?.tokenUrl === 'string' ? o.tokenUrl : ''
  if (!clientId || !authorizeUrl || !tokenUrl) return null
  const scopes =
    o && Array.isArray(o.scopes) ? o.scopes.filter((s): s is string => typeof s === 'string') : []
  return { clientId, authorizeUrl, tokenUrl, scopes }
}

export function oauthSecretIsSet(authConfig: string | null): boolean {
  return Boolean(parseOauthBlock(authConfig)?.clientSecretCiphertext)
}

function parseOauthBlock(authConfig: string | null): Record<string, unknown> | undefined {
  if (!authConfig) return undefined
  try {
    return (JSON.parse(authConfig) as { oauth?: Record<string, unknown> }).oauth
  } catch {
    return undefined
  }
}
