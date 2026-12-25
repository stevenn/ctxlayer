/**
 * The fetch every outbound OAuth-endpoint request goes through — metadata
 * discovery, dynamic client registration, code exchange, refresh.
 *
 * On the DCR path those URLs are not admin-entered: they come from the
 * upstream's own metadata (`authorization_servers`, `token_endpoint`,
 * `registration_endpoint`), so the registration-time checks on the upstream
 * URL say nothing about them. This applies the same trust boundary at the
 * dial site:
 *
 *  - https only (loopback http stays allowed for local dev);
 *  - never this deployment's own origin — a metadata document must not be
 *    able to aim a registration or token POST at ctxlayer's own
 *    `/oauth/register` or `/oauth/token`;
 *  - GET/HEAD follow redirects hop by hop with the https check repeated;
 *  - anything else (the POSTs that carry a code, a refresh token or a client
 *    secret) follows NO redirect. A 307/308 would replay that body to
 *    whatever host the endpoint names, and no token endpoint legitimately
 *    redirects.
 */

import { isSameOrigin } from '@ctxlayer/shared'
import type { Env } from '../env'
import { assertSafeFetchUrl, fetchWithSafeRedirects } from '../util/safe-fetch'

const CONTEXT = 'oauth-endpoint'

export function oauthEndpointFetch(env: Pick<Env, 'PUBLIC_BASE_URL'>): typeof fetch {
  return async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = input instanceof Request ? input.url : String(input)
    const method = (
      init?.method ?? (input instanceof Request ? input.method : 'GET')
    ).toUpperCase()
    // (No base URL configured ⇒ no own origin to protect; never the case in
    // a deployment, where `env.ts` requires it.)
    if (env.PUBLIC_BASE_URL && isSameOrigin(url, env.PUBLIC_BASE_URL)) {
      throw new Error(`${CONTEXT}: refusing to call this deployment's own origin`)
    }
    if (method === 'GET' || method === 'HEAD') {
      return fetchWithSafeRedirects(url, init, CONTEXT)
    }
    assertSafeFetchUrl(url, CONTEXT)
    const res = await fetch(url, { ...init, redirect: 'manual' })
    if (res.status >= 300 && res.status < 400) {
      if (res.body) await res.body.cancel().catch(() => {})
      throw new Error(`${CONTEXT}: refusing to follow a redirect on a ${method}`)
    }
    return res
  }
}
