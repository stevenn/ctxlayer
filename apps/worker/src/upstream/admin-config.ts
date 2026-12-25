/**
 * Policy applied to admin-supplied upstream config before it persists —
 * timeout clamping, static-OAuth secret sealing, and the OAuth-endpoint
 * self-loop guard. Lives with the upstream domain (not the admin route
 * file) so the rules read next to the client/catalogue code they protect.
 */

import {
  isSameOrigin,
  isStaticOAuthConfig,
  sameAuthorizationServer,
  type UpdateUpstreamRequest,
  type UpstreamAuthConfig
} from '@ctxlayer/shared'
import type { Env } from '../env'
import { seal, sealedToString } from '../crypto/aead'
import { UPSTREAM_TIMEOUT_CLAMP_MS } from './http-client'
import { pinnedAuthorizationServer } from './authorization-server-pin'

/**
 * Defensive clamp on per-upstream timeout overrides before they hit D1.
 * A 150-300s call blocks the serial McpSessionDO for that whole window
 * (docs/plan/I-upstream-resilience.md §I5.1), so no upstream may opt into
 * a window longer than the platform-safe hard cap. The client re-clamps
 * on read; this just keeps the persisted values honest for the admin UI.
 */
export function clampTimeouts(
  cfg: UpdateUpstreamRequest['authConfig']
): UpdateUpstreamRequest['authConfig'] {
  if (!cfg?.timeouts) return cfg
  const clamp = (v: number | undefined) =>
    v === undefined ? undefined : Math.min(v, UPSTREAM_TIMEOUT_CLAMP_MS)
  return {
    ...cfg,
    timeouts: {
      callMs: clamp(cfg.timeouts.callMs),
      maxCallMs: clamp(cfg.timeouts.maxCallMs),
      listMs: clamp(cfg.timeouts.listMs)
    }
  }
}

/**
 * Seal the write-only static-OAuth `clientSecret` from the admin form into
 * `clientSecretCiphertext`, and strip the plaintext so it never reaches D1.
 * On edit with no new secret, carry the existing sealed value forward —
 * PATCH replaces the whole auth_config column and the read path redacts the
 * ciphertext, so the form can't round-trip it. No-op when there's no oauth
 * block (every non-`user_oauth` upstream, and DCR clients).
 */
export async function prepareOAuthSecret(
  cfg: UpdateUpstreamRequest['authConfig'],
  env: Env,
  current: UpstreamAuthConfig | undefined
): Promise<UpdateUpstreamRequest['authConfig']> {
  if (!cfg?.oauth) return cfg
  const oauth = { ...cfg.oauth }
  if (oauth.clientSecret) {
    const sealed = await seal(oauth.clientSecret, env.ENCRYPTION_KEY)
    oauth.clientSecretCiphertext = sealedToString(sealed)
  } else if (current?.oauth?.clientSecretCiphertext) {
    oauth.clientSecretCiphertext = current.oauth.clientSecretCiphertext
  }
  oauth.clientSecret = undefined // never persist plaintext (dropped by JSON.stringify)
  return { ...cfg, oauth }
}

/**
 * Drop the legacy flat DCR mirror (`oauth.client_id` / `oauth.client_secret`)
 * from admin-supplied config.
 *
 * ctxlayer used to persist those beside `client_info` on every dynamic client
 * registration. Nothing ever read them — `UpstreamOAuthProvider` answers from
 * `client_info`, and the static/pre-registered path uses camelCase `clientId`
 * — and the secret copy put a plaintext credential in a second slot of an
 * unencrypted column. The write is gone; this closes the other way they
 * persist: the read path does not redact `client_id` (it is an identifier,
 * not a secret), so the drawer round-trips it straight back on every save.
 * Stripping it here means one admin edit cleans a legacy row, instead of it
 * surviving until the upstream happens to re-register.
 *
 * Strategy-agnostic on purpose: the snake_case pair is never valid input
 * on any path, so there is no branch to get wrong.
 */
export function dropLegacyDcrMirror(
  cfg: UpdateUpstreamRequest['authConfig']
): UpdateUpstreamRequest['authConfig'] {
  if (!cfg?.oauth) return cfg
  const { client_id: _legacyId, client_secret: _legacySecret, ...oauth } = cfg.oauth
  return { ...cfg, oauth }
}

/**
 * Carry a DCR upstream's client registration across an admin edit.
 *
 * `oauth.client_info` is what ctxlayer got back from the upstream's Dynamic
 * Client Registration, and EVERY user's stored refresh token is bound to the
 * client_id inside it. It is server-only: the
 * admin read path redacts it (`redactOAuthSecrets`), so the drawer can only
 * ever send the config back WITHOUT it — and PATCH replaces the whole
 * `auth_config` column. Unguarded, saving any field on a connected DCR
 * upstream (a timeout, the authorization lifetime) silently dropped the
 * registration; the next `auth()` run re-registered under a NEW client_id and
 * every user's refresh then failed as "issued to another client" — a mass
 * forced re-auth from an innocent edit. (Latent until 2026-09-17: every prod
 * edit so far happened before the first user connected.)
 *
 * Dropped on purpose only when the registration stops being valid: `keep` is
 * false when the strategy leaves `user_oauth` or the URL changes (a different
 * server/AS), and a switch to a pre-registered static client wins outright.
 */
export function preserveDcrClient(
  cfg: UpdateUpstreamRequest['authConfig'],
  current: UpstreamAuthConfig | undefined,
  keep: boolean
): UpdateUpstreamRequest['authConfig'] {
  const dcr = current?.oauth
  if (!dcr?.client_info) return cfg
  if (!cfg) {
    if (keep) return cfg
    // A URL- or strategy-only edit carries no config, so "send the config
    // back without client_info" never happens by itself: write the current
    // config minus the registration, or it would outlive the server it was
    // made with.
    const { client_info: _dropped, ...oauth } = dcr
    return { ...current, oauth } as UpdateUpstreamRequest['authConfig']
  }
  if (!keep) return cfg
  if (isStaticOAuthConfig(cfg)) return cfg
  return {
    ...cfg,
    oauth: {
      ...(cfg.oauth ?? {}),
      client_info: dcr.client_info
    }
  }
}

/**
 * Carry the authorization-server pin across an admin edit, the same way the
 * registration is carried: kept while the upstream stays the same server
 * under `user_oauth`, dropped with it otherwise (a new URL legitimately has
 * a new authorization server, to be pinned afresh). An edit that names a
 * DIFFERENT server than the current pin is an admin approving a change and
 * is left as sent.
 */
export function carryAuthorizationServerPin(
  cfg: UpdateUpstreamRequest['authConfig'],
  current: UpstreamAuthConfig | undefined,
  keep: boolean
): UpdateUpstreamRequest['authConfig'] {
  const pinned = pinnedAuthorizationServer(current)
  if (!pinned) return cfg
  if (keep) {
    if (!cfg || isStaticOAuthConfig(cfg) || cfg.oauth?.authorizationServer) return cfg
    return { ...cfg, oauth: { ...(cfg.oauth ?? {}), authorizationServer: pinned } }
  }
  // A URL- or strategy-only edit carries no config: write the current one
  // without the pin, or it would outlive the server it was approved for.
  const base = cfg ?? current
  const sent = base?.oauth?.authorizationServer
  if (!base?.oauth || !sent || !sameAuthorizationServer(sent, pinned)) return cfg
  const { authorizationServer: _dropped, ...oauth } = base.oauth
  return { ...base, oauth } as UpdateUpstreamRequest['authConfig']
}

/**
 * Self-loop guard for admin-supplied static-OAuth endpoints — same rule as
 * the upstream URL itself (and as `admin-git-sources.ts` applies to its
 * `tokenUrl`): the worker must never POST the authorization code + sealed
 * client secret back into its own origin.
 */
export function oauthEndpointSelfLoop(
  cfg: UpdateUpstreamRequest['authConfig'],
  env: Env
): boolean {
  const oauth = cfg?.oauth
  if (!oauth) return false
  return [oauth.authorizeUrl, oauth.tokenUrl, oauth.authorizationServer].some(
    (u) => typeof u === 'string' && isSameOrigin(u, env.PUBLIC_BASE_URL)
  )
}

/** Origin of a URL, or null when absent/unparseable. */
function originOf(url: string | undefined | null): string | null {
  if (!url) return null
  try {
    return new URL(url).origin
  } catch {
    return null
  }
}

/**
 * Where a config's token requests go: the admin-entered token endpoint's
 * origin in pre-registered (static) mode, null in DCR mode (discovered).
 */
function tokenEndpointOrigin(cfg: UpstreamAuthConfig | undefined | null): string | null {
  return isStaticOAuthConfig(cfg) ? originOf(cfg?.oauth?.tokenUrl) : null
}

export interface CredentialTarget {
  url: string | null
  authStrategy: string
  authConfig: UpstreamAuthConfig | undefined
}

/**
 * True when an edit changes WHO stored credentials would be sent to: a new
 * upstream origin, a different auth strategy, or a different token endpoint
 * (including a switch between DCR and a pre-registered client). Stored tokens
 * were issued for the old target; the caller must drop them rather than let
 * the next call or refresh hand them to the new one. A path-only URL change
 * on the same origin does not count.
 */
export function credentialTargetChanged(before: CredentialTarget, after: CredentialTarget): boolean {
  if (originOf(before.url) !== originOf(after.url)) return true
  if (before.authStrategy !== after.authStrategy) return true
  if (after.authStrategy !== 'user_oauth') return false
  return tokenEndpointOrigin(before.authConfig) !== tokenEndpointOrigin(after.authConfig)
}

/**
 * True when a static-OAuth edit moves the token endpoint to another origin
 * without supplying the client secret again. The sealed secret is write-only
 * by design; carrying it forward here would post it to the new endpoint — an
 * admin who can no longer read the secret could exfiltrate it by repointing
 * the URL. Shared with the git OAuth config route.
 */
export function clientSecretNeedsReentry(
  current: { tokenUrl?: string; clientSecretCiphertext?: string } | undefined,
  next: { tokenUrl?: string; clientSecret?: string } | undefined
): boolean {
  if (!current?.clientSecretCiphertext || !next?.tokenUrl || next.clientSecret) return false
  return originOf(current.tokenUrl) !== originOf(next.tokenUrl)
}
