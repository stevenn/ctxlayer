/**
 * "Check this URL" for an upstream an admin is about to register: which
 * transport it speaks, whether it wants credentials, and — when it does —
 * which authorization server it names and whether ctxlayer can register
 * itself there. The answer becomes the form's defaults, so a wrong URL,
 * transport or auth mode shows up before the upstream is saved rather than
 * when the first user tries to connect.
 *
 * This is an admin-driven fetch of an arbitrary URL, so it is deliberately
 * narrow:
 *  - every request goes through the same trust checks as a real dial
 *    (https only, never this deployment, redirects re-checked hop by hop);
 *  - nothing stored is attached — no credential, no header config;
 *  - it only reads: one unauthenticated `initialize`, one SSE GET, and the
 *    well-known metadata documents. It never registers a client;
 *  - every response is size-capped and time-boxed;
 *  - the result is a fixed set of parsed fields, with upstream-supplied
 *    strings sanitised and capped. No response body, status text or error
 *    message is passed through — the caller learns what a setup form needs
 *    and nothing a port scanner would want.
 */

import {
  discoverOAuthServerInfo,
  extractWWWAuthenticateParams
} from '@modelcontextprotocol/sdk/client/auth.js'
import type { ProbeUpstreamResponse, SupportedTransport } from '@ctxlayer/shared'
import { isHttpsOrLoopback, isSameOrigin } from '@ctxlayer/shared'
import type { Env } from '../env'
import { sanitizeUntrustedText } from '../mcp/provenance'
import { readTextCapped } from '../util/safe-fetch'
import { oauthEndpointFetch } from './oauth-fetch'

const STEP_TIMEOUT_MS = 8_000
const MAX_BODY_BYTES = 64 * 1024
const MAX_SCOPES = 50
const MAX_FIELD_CHARS = 200
/** Where the upstream OAuth callback lands — what a pre-registered app must allow. */
const REDIRECT_PATH = '/api/upstreams/oauth/callback'

type ProbeEnv = Pick<Env, 'PUBLIC_BASE_URL'>
type Problem = NonNullable<ProbeUpstreamResponse['problem']>

interface TransportFinding {
  transport: SupportedTransport | null
  auth: ProbeUpstreamResponse['auth']
  serverName: string | null
  /** The 401 response, kept only to read its `WWW-Authenticate` header. */
  challenge: Response | null
  problem: Problem | null
}

export async function probeUpstream(env: ProbeEnv, url: string): Promise<ProbeUpstreamResponse> {
  const redirectUri = new URL(REDIRECT_PATH, env.PUBLIC_BASE_URL).toString()
  const found = await detectTransport(env, url)
  const oauth =
    found.auth === 'required' ? await discoverOAuth(env, url, found.challenge) : null

  let recommended: ProbeUpstreamResponse['recommended'] = null
  if (found.transport && found.auth === 'none') {
    recommended = { transport: found.transport, authStrategy: 'none', oauthMode: null }
  } else if (found.transport && found.auth === 'required') {
    recommended = oauth
      ? {
          transport: found.transport,
          authStrategy: 'user_oauth',
          oauthMode: oauth.dynamicRegistration ? 'dcr' : 'static'
        }
      : // Wants a credential but publishes no OAuth metadata: a pasted token.
        { transport: found.transport, authStrategy: 'user_bearer', oauthMode: null }
  }

  return {
    reachable: found.transport !== null,
    transport: found.transport,
    auth: found.auth,
    serverName: found.serverName,
    oauth,
    recommended,
    redirectUri,
    problem: found.problem
  }
}

// ----- transport + auth ---------------------------------------------------

async function detectTransport(env: ProbeEnv, url: string): Promise<TransportFinding> {
  const none = (problem: Problem): TransportFinding => ({
    transport: null,
    auth: 'unknown',
    serverName: null,
    challenge: null,
    problem
  })

  // Streamable HTTP: an unauthenticated `initialize`.
  let res: Response
  try {
    res = await boundedFetch(env, url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream'
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-06-18',
          capabilities: {},
          clientInfo: { name: 'ctxlayer-probe', version: '1' }
        }
      })
    })
  } catch (err) {
    return none(failureOf(err))
  }

  if (res.status === 401) {
    return { transport: 'streamable_http', auth: 'required', serverName: null, challenge: res, problem: null }
  }
  if (res.ok) {
    const name = serverNameFrom(await readTextCapped(res, MAX_BODY_BYTES, 'probe').catch(() => ''))
    // A 200 that is not an MCP answer (a marketing page, a health check)
    // must not be mistaken for a working upstream.
    if (name === undefined) return none('not_mcp')
    return { transport: 'streamable_http', auth: 'none', serverName: name, challenge: null, problem: null }
  }
  await res.body?.cancel().catch(() => {})
  if (res.status >= 300 && res.status < 400) return none('login_redirect')
  if (res.status === 403) return none('forbidden')

  // Not a streamable endpoint (404 / 405 / 400 …): the legacy SSE transport
  // answers a GET with an event stream.
  let sse: Response
  try {
    sse = await boundedFetch(env, url, { method: 'GET', headers: { accept: 'text/event-stream' } })
  } catch (err) {
    return none(failureOf(err))
  }
  const isStream = (sse.headers.get('content-type') ?? '').includes('text/event-stream')
  if (sse.status === 401) {
    return { transport: 'sse', auth: 'required', serverName: null, challenge: sse, problem: null }
  }
  await sse.body?.cancel().catch(() => {})
  if (sse.ok && isStream) {
    return { transport: 'sse', auth: 'none', serverName: null, challenge: null, problem: null }
  }
  return none('not_mcp')
}

/**
 * `serverInfo.name` from an initialize result — plain JSON or the first SSE
 * `data:` frame. `undefined` = not a JSON-RPC answer at all; `null` = an MCP
 * answer without a usable name.
 */
function serverNameFrom(body: string): string | null | undefined {
  const candidates = [body, ...body.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5))]
  for (const raw of candidates) {
    try {
      const j = JSON.parse(raw) as { jsonrpc?: unknown; result?: { serverInfo?: { name?: unknown } } }
      if (j?.jsonrpc !== '2.0') continue
      const name = j.result?.serverInfo?.name
      return typeof name === 'string' && name.trim() ? clean(name) : null
    } catch {
      // not this candidate
    }
  }
  return undefined
}

// ----- OAuth metadata -----------------------------------------------------

async function discoverOAuth(
  env: ProbeEnv,
  url: string,
  challenge: Response | null
): Promise<ProbeUpstreamResponse['oauth']> {
  const hinted = challenge ? extractWWWAuthenticateParams(challenge).resourceMetadataUrl : undefined
  // The challenge is upstream-supplied: only follow a metadata pointer that
  // would pass the same checks as any other URL we dial.
  const resourceMetadataUrl = hinted && dialable(env, hinted.toString()) ? hinted : undefined
  try {
    const info = await discoverOAuthServerInfo(url, {
      resourceMetadataUrl,
      fetchFn: (input, init) => boundedFetch(env, String(input), init, true)
    })
    const meta = info.authorizationServerMetadata
    if (!meta || !dialable(env, String(info.authorizationServerUrl))) return null
    const endpoint = (v: unknown): string | null =>
      typeof v === 'string' && dialable(env, v) ? v : null
    const scopes = info.resourceMetadata?.scopes_supported ?? meta.scopes_supported ?? []
    return {
      authorizationServer: clean(String(info.authorizationServerUrl)),
      dynamicRegistration: endpoint(meta.registration_endpoint) !== null,
      authorizeUrl: endpoint(meta.authorization_endpoint),
      tokenUrl: endpoint(meta.token_endpoint),
      scopes: scopes
        .filter((s): s is string => typeof s === 'string' && s.length > 0)
        .slice(0, MAX_SCOPES)
        .map(clean)
    }
  } catch {
    return null
  }
}

// ----- shared helpers -----------------------------------------------------

/** A URL the probe may name back or dial: https (or dev loopback), never ourselves. */
function dialable(env: ProbeEnv, url: string): boolean {
  return isHttpsOrLoopback(url) && !isSameOrigin(url, env.PUBLIC_BASE_URL)
}

/**
 * One probe request: trust-checked, time-boxed, and — for the metadata
 * documents the SDK parses itself — size-capped before it is handed over.
 */
async function boundedFetch(
  env: ProbeEnv,
  url: string,
  init: RequestInit | undefined,
  capBody = false
): Promise<Response> {
  const method = (init?.method ?? 'GET').toUpperCase()
  // The guarded fetch refuses a redirect on a POST by throwing; here a
  // redirect is an ANSWER (a login wall), so dial POSTs directly — after the
  // same checks — and let the caller read the status.
  const res =
    method === 'GET' || method === 'HEAD'
      ? await oauthEndpointFetch(env)(url, { ...init, signal: AbortSignal.timeout(STEP_TIMEOUT_MS) })
      : await checkedPost(env, url, init)
  if (!capBody) return res
  const text = await readTextCapped(res, MAX_BODY_BYTES, 'probe')
  return new Response(text, { status: res.status, headers: res.headers })
}

async function checkedPost(
  env: ProbeEnv,
  url: string,
  init: RequestInit | undefined
): Promise<Response> {
  if (!dialable(env, url)) throw new Error('probe: refusing to dial this url')
  return fetch(url, { ...init, redirect: 'manual', signal: AbortSignal.timeout(STEP_TIMEOUT_MS) })
}

function failureOf(err: unknown): Problem {
  const name = err instanceof Error ? err.name : ''
  return name === 'TimeoutError' || name === 'AbortError' ? 'timeout' : 'unreachable'
}

/** Upstream-supplied text bound for an admin's screen: sanitised and capped. */
function clean(s: string): string {
  return sanitizeUntrustedText(s).slice(0, MAX_FIELD_CHARS)
}
