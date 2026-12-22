/**
 * Host-scoping for hosted artifacts (docs/plan/P-artifacts.md).
 *
 * An artifact page runs arbitrary JavaScript. It is served from its own
 * hostname, on the same Worker, so that it can never reach the API as the
 * viewer:
 *   - the artifact host answers `/_artifact/*` only. No API, no sign-in, so
 *     no session cookie can ever be issued there;
 *   - every other host answers 404 for `/_artifact/*`.
 *
 * There is no same-host fallback. An unset, unparsable or shared
 * ARTIFACT_PUBLIC_URL turns the feature off instead of serving artifacts next
 * to the session (and a value equal to the app host would otherwise 404 the
 * whole app).
 */

import type { Env } from '../env'

type HostEnv = Pick<Env, 'ARTIFACT_PUBLIC_URL' | 'PUBLIC_BASE_URL' | 'MCP_PUBLIC_URL'>

export const ARTIFACT_PATH_PREFIX = '/_artifact/'

function parse(url: string | undefined): URL | null {
  if (!url) return null
  try {
    return new URL(url)
  } catch {
    return null
  }
}

/** Origin of the artifact host, or null when artifact hosting is off. */
export function artifactHostUrl(env: HostEnv): string | null {
  const url = parse(env.ARTIFACT_PUBLIC_URL)
  if (!url || url.protocol !== 'https:') return null
  // Compared on hostname, not host: cookies ignore the port, so another port
  // on the app's hostname is not a separate host.
  const taken = [env.PUBLIC_BASE_URL, env.MCP_PUBLIC_URL].map((u) => parse(u)?.hostname)
  return taken.includes(url.hostname) ? null : url.origin
}

/** True when the request arrived on the artifact host. */
export function isArtifactHost(req: Request, env: HostEnv): boolean {
  const origin = artifactHostUrl(env)
  return origin !== null && new URL(req.url).host === new URL(origin).host
}

/** True when this request must 404: right path on the wrong host, or the reverse. */
export function isBlockedByArtifactHost(req: Request, env: HostEnv): boolean {
  const isArtifactPath = new URL(req.url).pathname.startsWith(ARTIFACT_PATH_PREFIX)
  return isArtifactPath !== isArtifactHost(req, env)
}
