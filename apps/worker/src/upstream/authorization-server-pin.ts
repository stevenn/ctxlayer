/**
 * The authorization-server pin for a DCR upstream.
 *
 * In DCR mode ctxlayer learns where to send users (and their authorization
 * codes and refresh tokens) from the upstream's own metadata, on every
 * connect and refresh. Unpinned, an upstream that is compromised — or simply
 * repointed — can name a new authorization server and the next user is sent
 * there without anyone having decided that. The pin is the server an admin
 * approved: recorded from the registration-time check, else from the first
 * registration. A later discovery that names another one is refused until an
 * admin looks at it and approves the change.
 */

import { sameAuthorizationServer, type UpstreamAuthConfig } from '@ctxlayer/shared'

export class AuthorizationServerChangedError extends Error {
  constructor(
    readonly pinned: string,
    readonly found: string
  ) {
    super('upstream names a different authorization server than the approved one')
    this.name = 'AuthorizationServerChangedError'
  }
}

/**
 * The approved authorization server for this config, or null when none is on
 * record. An explicit pin wins; otherwise the server the stored client
 * registration was made with (the MCP SDK stamps it as `client_info.issuer`),
 * which covers upstreams registered before the pin existed.
 */
export function pinnedAuthorizationServer(cfg: UpstreamAuthConfig | undefined): string | null {
  const oauth = cfg?.oauth
  if (!oauth) return null
  if (oauth.authorizationServer) return oauth.authorizationServer
  const issuer = (oauth.client_info as { issuer?: unknown } | undefined)?.issuer
  return typeof issuer === 'string' && issuer ? issuer : null
}

/** Throws when discovery named a server other than the approved one. */
export function assertAuthorizationServerPinned(
  cfg: UpstreamAuthConfig | undefined,
  found: string
): void {
  const pinned = pinnedAuthorizationServer(cfg)
  if (pinned && !sameAuthorizationServer(pinned, found)) {
    throw new AuthorizationServerChangedError(pinned, found)
  }
}
