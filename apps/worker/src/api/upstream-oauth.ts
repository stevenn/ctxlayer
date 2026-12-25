/**
 * Outbound OAuth flow for `user_oauth` upstreams (e.g. Notion MCP).
 *
 * - `GET /api/upstreams/:id/oauth/start` — required-user. Builds a per-
 *   request `UpstreamOAuthProvider`, hands it to the SDK's `auth(...)`
 *   orchestrator with `serverUrl = upstream.url`. The SDK runs discovery,
 *   DCR if needed, generates PKCE, and calls
 *   `provider.redirectToAuthorization(url)` — we capture the URL and
 *   return a 302 to it. If `auth()` returns `'AUTHORIZED'` (tokens
 *   already valid) we just redirect back to `/upstreams` — no flow
 *   needed.
 *
 * - `GET /api/upstreams/oauth/callback?code=&state=` — required-user.
 *   Reads `{verifier, userId, upstreamId}` from `OAUTH_KV` using the
 *   `state` query param, verifies the caller matches the original
 *   user (anti-pivot defence), loads the upstream, builds a provider
 *   bound to that state, and calls `auth(provider, {serverUrl,
 *   authorizationCode})`. SDK exchanges the code → tokens → calls
 *   `provider.saveTokens()` which seals them into `user_credentials`.
 *
 * The callback path is GLOBAL (not per-upstream) so we only need one
 * redirect_uri registered per ctxlayer deployment.
 */

import { Hono, type Context } from 'hono'
import { auth as mcpAuth } from '@modelcontextprotocol/sdk/client/auth.js'
import { OAuthError } from '@modelcontextprotocol/sdk/server/auth/errors.js'
import type { Env } from '../env'
import { requireUser, type AuthedVariables } from '../auth/middleware'
import {
  getUpstreamVisibleToUser,
  parseAuthConfig,
  type UpstreamServerRow
} from '../db/queries/upstreams'
import { deleteUserCredential } from '../db/queries/upstream-credentials'
import {
  UpstreamOAuthProvider,
  deleteVerifierState,
  readVerifierState,
  type OAuthReturnTarget
} from '../upstream/oauth-provider'
import {
  buildAuthorizeRedirect,
  exchangeCode,
  refreshStatic,
  staticOAuth
} from '../upstream/oauth-static'
import { refreshCatalogueByUpstreamId, warmCatalogueAndLog } from '../upstream/catalogue'
import { notFound } from './respond'
import { errMessage } from '../util/errors'
import { AuthorizationServerChangedError } from '../upstream/authorization-server-pin'
import { newCorrelationId } from '../mcp/upstream-error'

// SPA paths we're allowed to bounce the user back to after the OAuth
// dance — `return_to=admin` lands them on the admin upstreams page
// instead of /upstreams, so admin onboarding flows don't context-switch.
const RETURN_PATHS: Record<OAuthReturnTarget, string> = {
  user: '/app/upstreams',
  admin: '/app/admin/upstreams'
}

function parseReturnTo(raw: string | undefined): OAuthReturnTarget {
  return raw === 'admin' ? 'admin' : 'user'
}

/**
 * Where the round-trip ends. An admin who started it from an upstream's own
 * page lands back on that page; the id is ours, never taken from the request.
 */
function spaReturnUrl(env: Env, target: OAuthReturnTarget, upstreamId?: string): string {
  const path =
    target === 'admin' && upstreamId
      ? `${RETURN_PATHS.admin}/${encodeURIComponent(upstreamId)}`
      : RETURN_PATHS[target]
  return new URL(path, env.PUBLIC_BASE_URL).toString()
}

export const upstreamOauthStartRoute = new Hono<{
  Bindings: Env
  Variables: AuthedVariables
}>()
upstreamOauthStartRoute.use('*', requireUser)

upstreamOauthStartRoute.get('/:id/oauth/start', async (c) => {
  // Two inner branches below delete stored credentials, and SameSite=Lax does
  // not stop a forced TOP-LEVEL cross-site navigation to a GET. Legit entries
  // are the SPA (same-origin navigation) or a hand-typed URL (none); reject
  // what the browser itself labels cross-site. An absent header (older
  // browsers, curl) passes — defense-in-depth on top of requireUser.
  const fetchSite = c.req.header('sec-fetch-site')
  if (fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'none') {
    return c.json({ error: 'cross_site_navigation' }, 403)
  }
  const userId = c.get('user').userId
  const id = c.req.param('id')
  // Visibility-gated, matching the git equivalent (`api/git-oauth.ts`): an
  // ungranted caller must not be able to start an OAuth dance against — or
  // even confirm the existence of — an upstream scoped to another team.
  const upstream = await getUpstreamVisibleToUser(c.env, userId, { id })
  if (!upstream) return notFound(c)
  if (upstream.auth_strategy !== 'user_oauth') {
    return c.json({ error: 'auth_strategy_mismatch', expected: 'user_oauth' }, 400)
  }
  const returnTo = parseReturnTo(c.req.query('return_to'))
  // `?renew=1`: force a fresh interactive authorization even though a working
  // credential is on file — the only way to restart a provider's absolute
  // grant lifetime before it runs out (see UpstreamOAuthProvider.forceInteractive).
  const renew = c.req.query('renew') === '1'

  try {
    return await runStart(c, upstream, userId, returnTo, true, renew)
  } catch (err) {
    // OAuth error during the refresh attempt — most commonly Notion (or
    // any upstream) rotating / revoking / expiring our stored
    // refresh_token. The SDK re-throws non-ServerError OAuthErrors
    // instead of falling through to startAuthorization, which leaves
    // the user stuck in a 502 loop unless we wipe the bad creds and
    // start a fresh dance. Self-heal once.
    if (err instanceof OAuthError) {
      console.warn(
        `[oauth] ${upstream.slug}: refresh rejected (${err.errorCode ?? 'unknown'}); clearing stored creds and retrying`
      )
      await deleteUserCredential(c.env, userId, upstream.id)
      try {
        return await runStart(c, upstream, userId, returnTo)
      } catch (retryErr) {
        return oauthStartFailed(c, upstream, retryErr, 'retry after wipe failed', returnTo)
      }
    }
    return oauthStartFailed(c, upstream, err, 'start failed', returnTo)
  }
})

/**
 * 502 for a failed OAuth start. SDK/upstream exception text can carry internal
 * hostnames or endpoint detail, so the browser gets a generic code + a `ref`
 * correlation id and the real message stays in the server log — the same
 * stance `git-oauth.ts` and the agent-facing `formatUpstreamError` take.
 */
function oauthStartFailed(
  c: StartCtx,
  upstream: UpstreamServerRow,
  err: unknown,
  what: string,
  returnTo: OAuthReturnTarget
): Response {
  const ref = newCorrelationId()
  if (err instanceof AuthorizationServerChangedError) {
    return authorizationServerChanged(c, upstream, err, returnTo)
  }
  console.error(`[oauth] [ref=${ref}] ${upstream.slug}: ${what}: ${errMessage(err)}`)
  return c.json(
    { error: 'oauth_start_failed', hint: `OAuth start failed upstream (ref=${ref}).` },
    502
  )
}

type StartCtx = Context<{ Bindings: Env; Variables: AuthedVariables }>

/**
 * The upstream names a sign-in service nobody approved. Not an outage, and
 * reconnecting cannot fix it, so send the user back with a message that says
 * who can — the hosts stay in the server log.
 */
function authorizationServerChanged(
  c: StartCtx,
  upstream: UpstreamServerRow,
  err: AuthorizationServerChangedError,
  returnTo: OAuthReturnTarget
): Response {
  const ref = newCorrelationId()
  console.error(
    `[oauth] [ref=${ref}] ${upstream.slug}: authorization server changed: approved ${err.pinned}, now ${err.found}`
  )
  return c.redirect(
    `${spaReturnUrl(c.env, returnTo, upstream.id)}?oauth_error=authorization_server_changed&desc=${encodeURIComponent(`ref:${ref}`)}`,
    302
  )
}

async function runStart(
  c: StartCtx,
  upstream: UpstreamServerRow,
  userId: string,
  returnTo: OAuthReturnTarget,
  // When true (the normal entry), an AUTHORIZED token that turns out to be
  // dead at the upstream's MCP layer triggers a wipe + a forced interactive
  // re-auth. The recursive call passes false to stop after one heal.
  selfHeal = true,
  // Skip the refresh-first shortcut and go straight to the provider's
  // authorize page (renewing a still-healthy grant).
  renew = false
) {
  const provider = new UpstreamOAuthProvider(c.env, upstream, userId, undefined, returnTo)
  provider.forceInteractive = renew

  // Resolve a usable access token (`access`) via one of two paths, or 302 to
  // the IdP when an interactive authorization is needed.
  let access: string | null
  const staticCfg = staticOAuth(parseAuthConfig(upstream.auth_config))
  if (staticCfg) {
    // Pre-registered (Entra) client — no SDK discovery/DCR. Try a refresh;
    // if there's nothing usable (or this is a renew), bounce to the
    // authorize endpoint.
    access = renew ? null : await refreshStatic(c.env, provider, staticCfg)
    if (!access) {
      return c.redirect(await buildAuthorizeRedirect(provider, staticCfg), 302)
    }
  } else {
    const result = await mcpAuth(provider, {
      serverUrl: upstream.url ?? '',
      fetchFn: provider.capturingFetch
    })
    if (result !== 'AUTHORIZED') {
      if (!provider.capturedRedirect) {
        // SDK returned 'REDIRECT' but didn't hand us a URL. Defensive: bail.
        return c.json({ error: 'oauth_redirect_missing' }, 500)
      }
      return c.redirect(provider.capturedRedirect.toString(), 302)
    }
    access = (await provider.tokens())?.access_token ?? null
  }

  // Tokens on file and accepted (possibly just refreshed). Reconnect doubles
  // as a force-refresh, so re-warm the catalogue — but SYNCHRONOUSLY, because
  // a user_oauth token can be accepted here yet still be rejected by the
  // upstream at the MCP layer with "session expired / re-authenticate"
  // (Linear's -32002). That rejection is invisible to auth()/refresh, so the
  // reconnect silently loops on the refresh path and never prompts a real
  // login. If the probe shows the token is dead, wipe it and fall through to
  // a full interactive authorization (once).
  const probe = await refreshCatalogueByUpstreamId(c.env, upstream.id, access)
  if (probe.ok) {
    console.log(
      `[catalogue] ${probe.slug}: re-warmed ${probe.toolsCount} tools after AUTHORIZED reconnect`
    )
  } else if (selfHeal && isReauthSignal(probe.message)) {
    console.warn(
      `[oauth] ${upstream.slug}: token accepted but rejected at MCP layer (${probe.reason}); wiping creds + forcing interactive re-auth`
    )
    await deleteUserCredential(c.env, userId, upstream.id)
    return runStart(c, upstream, userId, returnTo, false)
  } else {
    console.warn(
      `[catalogue] ${upstream.slug}: reconnect-AUTHORIZED refresh failed (${probe.reason})${
        probe.message ? `: ${probe.message}` : ''
      }`
    )
  }
  return c.redirect(
    `${spaReturnUrl(c.env, returnTo, upstream.id)}?oauth_connected=${encodeURIComponent(upstream.slug)}`,
    302
  )
}

export const upstreamOauthCallbackRoute = new Hono<{
  Bindings: Env
  Variables: AuthedVariables
}>()
upstreamOauthCallbackRoute.use('*', requireUser)

upstreamOauthCallbackRoute.get('/callback', async (c) => {
  const userId = c.get('user').userId
  const code = c.req.query('code')
  const state = c.req.query('state')
  const errParam = c.req.query('error')

  // returnTo isn't known yet if state is missing/expired; default to
  // the user-side page in that degenerate path so we still land
  // somewhere sensible.
  let returnTo: OAuthReturnTarget = 'user'

  if (errParam) {
    // Forward only the enumerable IdP error CODE; the free-text
    // error_description lands in browser history + access logs, so it stays
    // in the server log (matching git-oauth's stricter stance).
    const desc = c.req.query('error_description') ?? ''
    if (desc) console.warn(`[oauth] callback error ${errParam}: ${desc}`)
    return c.redirect(
      `${spaReturnUrl(c.env, returnTo)}?oauth_error=${encodeURIComponent(errParam)}`,
      302
    )
  }
  if (!code || !state) {
    return c.json({ error: 'oauth_callback_missing_params' }, 400)
  }

  const stored = await readVerifierState(c.env, state)
  if (!stored) return c.json({ error: 'oauth_state_unknown_or_expired' }, 400)
  if (stored.userId !== userId) {
    // Different user finished the dance — refuse to inject tokens
    // into someone else's account.
    return c.json({ error: 'oauth_user_mismatch' }, 403)
  }
  returnTo = stored.returnTo ?? 'user'

  // Re-check visibility at token time, matching the git twin
  // (`api/git-oauth.ts`): a grant revoked mid-dance must not still land
  // a credential.
  const upstream = await getUpstreamVisibleToUser(c.env, userId, { id: stored.upstreamId })
  if (!upstream) return notFound(c)

  const provider = new UpstreamOAuthProvider(c.env, upstream, userId, state)
  const staticCfg = staticOAuth(parseAuthConfig(upstream.auth_config))
  try {
    if (staticCfg) {
      // Pre-registered (Entra) client: plain auth-code exchange, no SDK.
      await exchangeCode(c.env, provider, staticCfg, code)
    } else {
      const result = await mcpAuth(provider, {
        serverUrl: upstream.url ?? '',
        authorizationCode: code,
        fetchFn: provider.capturingFetch
      })
      if (result !== 'AUTHORIZED') {
        return c.json({ error: 'oauth_exchange_did_not_authorize' }, 502)
      }
    }
  } catch (err) {
    // Generic code + ref in the URL; exception text (SDK internals, endpoint
    // URLs) stays server-side. The SPA banner renders "OAuth failed:
    // exchange — ref:XXXX", enough to correlate with the log line.
    if (err instanceof AuthorizationServerChangedError) {
      return authorizationServerChanged(c, upstream, err, returnTo)
    }
    const ref = newCorrelationId()
    console.error(`[oauth] [ref=${ref}] callback exchange failed for ${upstream.slug}:`, err)
    return c.redirect(
      `${spaReturnUrl(c.env, returnTo, upstream.id)}?oauth_error=exchange&desc=${encodeURIComponent(`ref:${ref}`)}`,
      302
    )
  } finally {
    // One-shot use — drop the verifier even on error so a replay can't
    // reuse it.
    await deleteVerifierState(c.env, state)
  }

  // Warm the tool catalogue immediately so the SPA reflects connection
  // success on reload. Best-effort.
  const access = (await provider.tokens())?.access_token ?? null
  c.executionCtx.waitUntil(
    warmCatalogueAndLog(c.env, {
      upstreamId: upstream.id,
      slug: upstream.slug,
      bearerToken: access,
      okContext: 'after OAuth',
      failLabel: 'post-OAuth refresh'
    })
  )

  return c.redirect(
    `${spaReturnUrl(c.env, returnTo, upstream.id)}?oauth_connected=${encodeURIComponent(upstream.slug)}`,
    302
  )
})

/**
 * Does an upstream catalogue-refresh error message signal that the token
 * was rejected for AUTH reasons (so a wipe + re-auth is warranted) vs a
 * transient network/5xx (where wiping creds would be wrong)? Narrow on
 * purpose — we delete stored creds on a match. Linear surfaces a JSON-RPC
 * -32002 "Session expired. Please re-authenticate." at the MCP layer; the
 * generic auth phrases cover other upstreams.
 */
export function isReauthSignal(msg: string | undefined | null): boolean {
  if (!msg) return false
  return /(-32002|session expired|re-?authenticate|invalid[_ ]token|unauthorized|\b401\b)/i.test(msg)
}
