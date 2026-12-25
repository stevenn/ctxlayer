import type { ProbeUpstreamResponse } from '@ctxlayer/shared'
import { OAUTH_STATIC, type FormAuthStrategy } from './helpers'

/** Host of a URL for display, or the raw string when it does not parse. */
function hostOf(url: string): string {
  try {
    return new URL(url).host
  } catch {
    return url
  }
}

const PROBLEMS: Record<NonNullable<ProbeUpstreamResponse['problem']>, string> = {
  unreachable: 'Nothing answered at this address. Check the URL.',
  timeout: 'The server took too long to answer. Try again, or check the URL.',
  not_mcp:
    'Something answered, but it is not an MCP server. Check the path — it often ends in /mcp or /sse.',
  login_redirect:
    'The address redirects to a login page instead of answering. It may sit behind a company sign-in.',
  forbidden:
    'The server refused the request. It may only accept certain networks, or need an extra header.'
}

/** What the check found, in one or two plain sentences. */
export function describeProbe(r: ProbeUpstreamResponse): { ok: boolean; text: string } {
  if (!r.reachable || !r.recommended) {
    return { ok: false, text: PROBLEMS[r.problem ?? 'not_mcp'] }
  }
  const found = r.serverName ? `Found an MCP server (${r.serverName}).` : 'Found an MCP server.'
  if (r.auth === 'none') return { ok: true, text: `${found} It needs no sign-in.` }
  if (!r.oauth) {
    return {
      ok: true,
      text: `${found} It wants a token and names no sign-in service, so each user pastes a personal token — or you set one shared token.`
    }
  }
  const at = hostOf(r.oauth.authorizationServer)
  return {
    ok: true,
    text: r.oauth.dynamicRegistration
      ? `${found} Each user signs in at ${at}. ctxlayer registers itself there, so there is nothing else to set up.`
      : `${found} Each user signs in at ${at}, which does not let ctxlayer register itself. Register an app there by hand with the redirect URL below, then enter its client ID.`
  }
}

/** The form's auth option for a check result, or null when nothing usable answered. */
export function recommendedFormStrategy(r: ProbeUpstreamResponse): FormAuthStrategy | null {
  if (!r.recommended) return null
  return r.recommended.oauthMode === 'static' ? OAUTH_STATIC : r.recommended.authStrategy
}
