/**
 * D1 queries for the upstream-server registry: `upstream_servers` row
 * CRUD plus the `upstream_visibility` rules that gate who can see (and
 * therefore use) each upstream. Visibility rules are additive — any
 * matching row grants access.
 *
 * Also home to the REST-layer composition helpers (`adminRowFor`,
 * `listUserUpstreamSummaries`) that join the sibling concerns:
 * the cached tool catalogue lives in `upstream-tools.ts`, user + shared
 * credentials in `upstream-credentials.ts`.
 */

import { publicUrl } from '../../util/public-url'
import type { Env } from '../../env'
import type {
  AdminUpstreamRow,
  SupportedTransport,
  UserUpstreamSummary,
  VisibilityRulePayload
} from '@ctxlayer/shared'
import {
  UPSTREAM_OAUTH_CALLBACK_PATH,
  resolveGrantExpiry,
  type AuthStrategy,
  type UpstreamAuthConfig
} from '@ctxlayer/shared'
import { DIALABLE_TRANSPORTS, isDialableTransport } from '../../upstream/upstream-client'
import { pinnedAuthorizationServer } from '../../upstream/authorization-server-pin'
import { buildPatchUpdate, newId } from './util'
import { countToolsForUpstream, countToolsForUpstreams, getToolsCachedAt } from './upstream-tools'
import {
  getUserCredential,
  getUserCredentialStatuses,
  hasSharedCredential,
  sharedCredentialUpstreamIds
} from './upstream-credentials'

// ----- upstream_servers --------------------------------------------------

export interface UpstreamServerRow {
  id: string
  slug: string
  display_name: string
  transport: string
  url: string | null
  auth_strategy: AuthStrategy
  auth_config: string // JSON
  enabled: number
  created_at: number
  updated_at: number
  /**
   * Median measured lifetime of this upstream's authorizations, whole days,
   * or null until enough have died here to mean anything (migration 0039).
   * Beats the admin-configured guess, loses to a provider-reported expiry —
   * `resolveGrantExpiry` owns that order.
   */
  observed_grant_days: number | null
  /**
   * Set = a user-private upstream (migration 0040): visible to this one user
   * only, on every path including the admin page. NULL = an org upstream
   * gated by `upstream_visibility`.
   */
  owner_user_id: string | null
}

export interface UpstreamConnection {
  id: string
  slug: string
  displayName: string
  transport: SupportedTransport
  url: string
  authStrategy: AuthStrategy
  authConfig: UpstreamAuthConfig
  enabled: boolean
}

export function parseAuthConfig(json: string): UpstreamAuthConfig {
  if (!json) return {}
  try {
    return JSON.parse(json) as UpstreamAuthConfig
  } catch {
    return {}
  }
}

/**
 * Strip OAuth secrets from an auth_config before it leaves the worker for
 * the admin SPA. The sealed/plaintext client secret and the DCR client_info
 * (which can carry a `client_secret`) are server-only; the form re-enters a
 * secret to change it and reads the `clientSecretConfigured` flag otherwise.
 */
function redactOAuthSecrets(cfg: UpstreamAuthConfig): UpstreamAuthConfig {
  if (!cfg.oauth) return cfg
  const { clientSecretCiphertext, clientSecret, client_secret, client_info, ...safe } = cfg.oauth
  void clientSecretCiphertext
  void clientSecret
  void client_secret
  void client_info
  // The registration is redacted, and with it the authorization server it was
  // made with — surface the approved one so the admin can see (and re-check)
  // where users are sent to sign in.
  const pinned = pinnedAuthorizationServer(cfg)
  return { ...cfg, oauth: pinned ? { ...safe, authorizationServer: pinned } : safe }
}

export function toUpstreamConnection(row: UpstreamServerRow): UpstreamConnection {
  if (!isDialableTransport(row.transport)) {
    // Only http/sse transports are supported. Any other transport value
    // (a legacy or forged DB row) must not surface to the proxy as a
    // dialable connection. Throwing keeps it out of the M4 callers.
    throw new Error(`unsupported_transport:${row.transport}`)
  }
  return {
    id: row.id,
    slug: row.slug,
    displayName: row.display_name,
    transport: row.transport,
    url: row.url ?? '',
    authStrategy: row.auth_strategy,
    authConfig: parseAuthConfig(row.auth_config),
    enabled: row.enabled === 1
  }
}

/**
 * The admin page's list: every org upstream plus the caller's OWN private
 * ones. Another admin's private upstream is left out — it must be as
 * invisible on the admin surface as on the agent one.
 */
export async function listUpstreamsForAdmin(
  env: Env,
  callerUserId: string
): Promise<UpstreamServerRow[]> {
  const res = await env.DB.prepare(
    `SELECT id, slug, display_name, transport, url, auth_strategy, auth_config,
            enabled, created_at, updated_at, observed_grant_days, owner_user_id
     FROM upstream_servers
     WHERE owner_user_id IS NULL OR owner_user_id = ?1
     ORDER BY display_name`
  )
    .bind(callerUserId)
    .all<UpstreamServerRow>()
  return res.results ?? []
}

/**
 * Single-row resolve for admin routes: `getUpstreamById` minus other users'
 * private upstreams, which come back null so the route 404s exactly as for
 * a nonexistent id.
 */
export async function getUpstreamForAdmin(
  env: Env,
  id: string,
  callerUserId: string
): Promise<UpstreamServerRow | null> {
  const row = await getUpstreamById(env, id)
  if (!row) return null
  if (row.owner_user_id !== null && row.owner_user_id !== callerUserId) return null
  return row
}

/**
 * Bare row fetch with NO visibility gate. System paths (queue consumers,
 * catalogue refresh) only — admin routes use `getUpstreamForAdmin`, which
 * also hides other users' private upstreams. Anything user- or
 * agent-facing must resolve through `getUpstreamVisibleToUser` /
 * `listUpstreamsVisibleToUser*` instead — an ungranted upstream must be
 * indistinguishable from a nonexistent one (CLAUDE.md security gotcha).
 */
export async function getUpstreamById(env: Env, id: string): Promise<UpstreamServerRow | null> {
  const row = await env.DB.prepare(
    `SELECT id, slug, display_name, transport, url, auth_strategy, auth_config,
            enabled, created_at, updated_at, observed_grant_days, owner_user_id
     FROM upstream_servers WHERE id = ?1`
  )
    .bind(id)
    .first<UpstreamServerRow>()
  return row ?? null
}

export interface CreateUpstreamInput {
  slug: string
  displayName: string
  transport: SupportedTransport
  url: string
  authStrategy: AuthStrategy
  authConfig: UpstreamAuthConfig
  enabled: boolean
  /** Set to create a user-private upstream owned by this user. */
  ownerUserId?: string | null
}

export async function createUpstream(
  env: Env,
  input: CreateUpstreamInput
): Promise<UpstreamServerRow> {
  const id = newId()
  const now = Math.floor(Date.now() / 1000)
  await env.DB.prepare(
    `INSERT INTO upstream_servers
       (id, slug, display_name, transport, url, auth_strategy, auth_config,
        enabled, created_at, updated_at, owner_user_id)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?9, ?10)`
  )
    .bind(
      id,
      input.slug,
      input.displayName,
      input.transport,
      input.url,
      input.authStrategy,
      JSON.stringify(input.authConfig),
      input.enabled ? 1 : 0,
      now,
      input.ownerUserId ?? null
    )
    .run()
  const row = await getUpstreamById(env, id)
  if (!row) throw new Error('upstream_insert_lost')
  return row
}

export interface PatchUpstreamInput {
  displayName?: string
  transport?: SupportedTransport
  url?: string
  authStrategy?: AuthStrategy
  authConfig?: UpstreamAuthConfig
  enabled?: boolean
}

export async function patchUpstream(
  env: Env,
  id: string,
  patch: PatchUpstreamInput
): Promise<void> {
  const update = buildPatchUpdate(
    'upstream_servers',
    {
      display_name: patch.displayName,
      transport: patch.transport,
      url: patch.url,
      auth_strategy: patch.authStrategy,
      auth_config: patch.authConfig === undefined ? undefined : JSON.stringify(patch.authConfig),
      enabled: patch.enabled === undefined ? undefined : patch.enabled ? 1 : 0
    },
    id
  )
  if (!update) return
  await env.DB.prepare(update.sql)
    .bind(...update.binds)
    .run()
}

/**
 * "Share with org": turn the caller's private upstream into an org one by
 * clearing the owner. One way. It arrives with no grants (none can exist on
 * a private upstream), so it stays invisible to everyone else until an admin
 * grants visibility. Returns false unless `ownerUserId` owned it.
 */
export async function shareUpstreamWithOrg(
  env: Env,
  id: string,
  ownerUserId: string
): Promise<boolean> {
  const res = await env.DB.prepare(
    `UPDATE upstream_servers SET owner_user_id = NULL, updated_at = ?3
     WHERE id = ?1 AND owner_user_id = ?2`
  )
    .bind(id, ownerUserId, Math.floor(Date.now() / 1000))
    .run()
  return (res.meta.changes ?? 0) > 0
}

export async function deleteUpstream(env: Env, id: string): Promise<void> {
  // CASCADE removes upstream_visibility + upstream_tools + user_credentials
  // rows that reference this upstream.
  await env.DB.prepare(`DELETE FROM upstream_servers WHERE id = ?1`).bind(id).run()
}

// ----- upstream_visibility -----------------------------------------------

interface VisibilityRow {
  upstream_id: string
  scope_kind: 'everyone' | 'team' | 'product' | 'role'
  scope_id: string
}

async function listVisibilityForUpstream(
  env: Env,
  upstreamId: string
): Promise<VisibilityRulePayload[]> {
  const res = await env.DB.prepare(
    `SELECT upstream_id, scope_kind, scope_id
     FROM upstream_visibility WHERE upstream_id = ?1`
  )
    .bind(upstreamId)
    .all<VisibilityRow>()
  return (res.results ?? []).map((r) => ({
    scopeKind: r.scope_kind,
    scopeId: r.scope_kind === 'everyone' ? null : r.scope_id
  }))
}

export async function replaceVisibility(
  env: Env,
  upstreamId: string,
  rules: VisibilityRulePayload[]
): Promise<void> {
  const stmts: D1PreparedStatement[] = [
    env.DB.prepare(`DELETE FROM upstream_visibility WHERE upstream_id = ?1`).bind(upstreamId)
  ]
  for (const r of rules) {
    const scopeId = r.scopeKind === 'everyone' ? '' : (r.scopeId ?? '')
    if (r.scopeKind !== 'everyone' && !scopeId) continue
    stmts.push(
      env.DB.prepare(
        `INSERT INTO upstream_visibility (upstream_id, scope_kind, scope_id)
         VALUES (?1, ?2, ?3)
         ON CONFLICT (upstream_id, scope_kind, scope_id) DO NOTHING`
      ).bind(upstreamId, r.scopeKind, scopeId)
    )
  }
  await env.DB.batch(stmts)
}

// Placeholder index for the first predicate bind after ?1 (user id) and
// the dialable-transport IN-list. All visible-to-user queries share it.
const VISIBLE_EXTRA_IDX = 2 + DIALABLE_TRANSPORTS.length

/**
 * Shared core of every visible-to-user upstream read: the user's
 * reachable teams / products / roles as CTEs, joined against
 * `upstream_visibility`, restricted to enabled + dialable rows. A private
 * upstream (`owner_user_id` set) matches its owner and nobody else — any
 * grant row on it is ignored. LEFT JOIN because a private upstream has no
 * grant rows at all.
 * `extraPredicate` (an `AND ...` clause using `?${VISIBLE_EXTRA_IDX}`
 * onward) narrows to one row / a slug set; the visibility, enabled and
 * transport filters can never be skipped by a caller.
 */
function visibleUpstreamsStmt(env: Env, userId: string, extraPredicate: string, extraBinds: string[]) {
  const transportIn = DIALABLE_TRANSPORTS.map((_, i) => `?${i + 2}`).join(',')
  return env.DB.prepare(
    `WITH user_teams AS (
       SELECT team_id FROM team_members WHERE user_id = ?1
     ),
     user_products AS (
       SELECT DISTINCT tp.product_id
       FROM team_products tp
       JOIN user_teams ut ON ut.team_id = tp.team_id
     ),
     user_roles_cte AS (
       SELECT role_id FROM user_roles WHERE user_id = ?1
     )
     SELECT DISTINCT u.id, u.slug, u.display_name, u.transport, u.url,
                     u.auth_strategy, u.auth_config, u.enabled,
                     u.created_at, u.updated_at, u.observed_grant_days,
                     u.owner_user_id
     FROM upstream_servers u
     LEFT JOIN upstream_visibility v ON v.upstream_id = u.id
     WHERE u.enabled = 1
       AND u.transport IN (${transportIn})
       AND (
         u.owner_user_id = ?1
         OR (u.owner_user_id IS NULL AND (
           v.scope_kind = 'everyone'
           OR (v.scope_kind = 'team'    AND v.scope_id IN (SELECT team_id FROM user_teams))
           OR (v.scope_kind = 'product' AND v.scope_id IN (SELECT product_id FROM user_products))
           OR (v.scope_kind = 'role'    AND v.scope_id IN (SELECT role_id FROM user_roles_cte))
         ))
       )
       ${extraPredicate}
     ORDER BY u.display_name`
  ).bind(userId, ...DIALABLE_TRANSPORTS, ...extraBinds)
}

/**
 * Return only the upstreams whose visibility rules admit `userId`.
 * "everyone" rows match unconditionally; team / product rows match if
 * the user is in that team or has access to that product (transitively
 * through their teams). Plus the user's own private upstreams.
 */
export async function listUpstreamsVisibleToUser(
  env: Env,
  userId: string
): Promise<UpstreamServerRow[]> {
  const res = await visibleUpstreamsStmt(env, userId, '', []).all<UpstreamServerRow>()
  return res.results ?? []
}

/**
 * Visible-or-nothing single-row resolve — THE way to fetch one upstream
 * on any user- or agent-facing path. Returns null for ungranted,
 * disabled, non-dialable and nonexistent alike, so callers can 404
 * without being able to distinguish them (CLAUDE.md security gotcha).
 */
export async function getUpstreamVisibleToUser(
  env: Env,
  userId: string,
  ref: { id: string } | { slug: string }
): Promise<UpstreamServerRow | null> {
  const [column, value] = 'id' in ref ? ['u.id', ref.id] : ['u.slug', ref.slug]
  const row = await visibleUpstreamsStmt(
    env,
    userId,
    `AND ${column} = ?${VISIBLE_EXTRA_IDX}`,
    [value]
  ).first<UpstreamServerRow>()
  return row ?? null
}

/**
 * Batch variant for multi-slug resolves (draft_skill): one round trip
 * for the requested slugs, same gate. Missing/ungranted slugs are simply
 * absent from the result.
 */
export async function listUpstreamsVisibleToUserBySlugs(
  env: Env,
  userId: string,
  slugs: string[]
): Promise<UpstreamServerRow[]> {
  if (slugs.length === 0) return []
  const slugIn = slugs.map((_, i) => `?${VISIBLE_EXTRA_IDX + i}`).join(',')
  const res = await visibleUpstreamsStmt(
    env,
    userId,
    `AND u.slug IN (${slugIn})`,
    slugs
  ).all<UpstreamServerRow>()
  return res.results ?? []
}

// ----- composition helpers used by the REST layer ------------------------

/**
 * Hydrate an `AdminUpstreamRow` from an upstream id. Joins visibility +
 * cached tool count + cached_at + the calling admin's connection
 * status. Returns null when the row is missing, is another user's private
 * upstream, or carries an unsupported (non-http/sse) transport.
 *
 * `currentUserConnected` lets the admin drawer show "you are
 * connected" / "you are not connected" badges and gate the Refresh
 * button — refresh uses the admin's own creds, so it can't work for
 * strategies the admin hasn't connected yet.
 */
export async function adminRowFor(
  env: Env,
  upstreamId: string,
  callerUserId: string
): Promise<AdminUpstreamRow | null> {
  const row = await getUpstreamForAdmin(env, upstreamId, callerUserId)
  if (!row) return null
  if (!isDialableTransport(row.transport)) return null
  const requiresUserCred = row.auth_strategy === 'user_bearer' || row.auth_strategy === 'user_oauth'
  const isSharedBearer = row.auth_strategy === 'shared_bearer'
  const [visibility, toolsCount, cachedAt, cred, sharedConfigured] = await Promise.all([
    listVisibilityForUpstream(env, upstreamId),
    countToolsForUpstream(env, upstreamId),
    getToolsCachedAt(env, upstreamId),
    requiresUserCred ? getUserCredential(env, callerUserId, upstreamId) : Promise.resolve(null),
    isSharedBearer ? hasSharedCredential(env, upstreamId) : Promise.resolve(false)
  ])
  // For shared_bearer, the "connection" is org-wide — every user is
  // connected as soon as the admin configures the token. For 'none'
  // there's no credential concept; always-on.
  const connectedForCaller = requiresUserCred
    ? cred !== null
    : isSharedBearer
      ? sharedConfigured
      : true
  const fullConfig = parseAuthConfig(row.auth_config)
  return {
    id: row.id,
    slug: row.slug,
    displayName: row.display_name,
    transport: row.transport,
    url: row.url ?? '',
    authStrategy: row.auth_strategy,
    authConfig: redactOAuthSecrets(fullConfig),
    enabled: row.enabled === 1,
    visibility,
    toolsCount,
    toolsCachedAt: cachedAt,
    currentUserConnected: connectedForCaller,
    sharedCredentialConfigured: sharedConfigured,
    clientSecretConfigured: Boolean(fullConfig.oauth?.clientSecretCiphertext),
    oauthRedirectUri: publicUrl(env, UPSTREAM_OAUTH_CALLBACK_PATH),
    observedGrantDays: row.observed_grant_days,
    private: row.owner_user_id !== null,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  }
}

/**
 * Hydrate the user-facing upstream list. Each entry already reflects
 * the caller's connected state + tool count.
 */
export async function listUserUpstreamSummaries(
  env: Env,
  userId: string
): Promise<UserUpstreamSummary[]> {
  const rows = await listUpstreamsVisibleToUser(env, userId)
  if (rows.length === 0) return []
  const sharedIds = rows.filter((r) => r.auth_strategy === 'shared_bearer').map((r) => r.id)
  const userCredIds = rows
    .filter((r) => r.auth_strategy === 'user_bearer' || r.auth_strategy === 'user_oauth')
    .map((r) => r.id)
  const nowSec = Math.floor(Date.now() / 1000)
  const [creds, sharedSet, counts] = await Promise.all([
    getUserCredentialStatuses(env, userId, userCredIds),
    sharedCredentialUpstreamIds(env, sharedIds),
    countToolsForUpstreams(
      env,
      rows.map((r) => r.id)
    )
  ])
  return rows.map((r) => {
    // Per-user credential strategies. Local only: the page branches on
    // `authStrategy` + `connected`, so this never went on the wire.
    const perUserCredential =
      r.auth_strategy === 'user_bearer' || r.auth_strategy === 'user_oauth'
    const isShared = r.auth_strategy === 'shared_bearer'
    const cred = creds.get(r.id)
    const connected = perUserCredential ? !!cred : isShared ? sharedSet.has(r.id) : true
    const needsReauth = !!cred?.needsReauth
    // Only a live user_oauth grant has a clock worth showing.
    const expiry =
      r.auth_strategy === 'user_oauth' && cred && !needsReauth
        ? resolveGrantExpiry(
            {
              providerExpiresAt: cred.authExpiresAt,
              grantedAt: cred.grantedAt,
              observedDays: r.observed_grant_days,
              configuredDays: parseAuthConfig(r.auth_config).grantLifetimeDays
            },
            nowSec
          )
        : null
    return {
      id: r.id,
      slug: r.slug,
      displayName: r.display_name,
      transport: r.transport as SupportedTransport,
      authStrategy: r.auth_strategy,
      connected,
      toolsCount: counts.get(r.id) ?? 0,
      needsReauth,
      authExpiresAt: expiry?.expiresAt ?? null,
      authExpiresSource: expiry?.source ?? null,
      // Visible rows only ever include the caller's OWN private upstreams.
      private: r.owner_user_id !== null
    }
  })
}

