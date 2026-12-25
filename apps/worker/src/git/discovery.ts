/**
 * Repo discovery for a git connection: list what its credential can reach,
 * remember that (shared token only), and — for the hourly job — notice
 * repositories that were not there before.
 *
 * Guards, each closing a way this could read more than an admin meant:
 *   - Discovery only LISTS and SUGGESTS. A repository is mirrored when an
 *     admin adds it; nothing is imported because it merely appeared.
 *   - The hourly job runs with the SHARED token only, and only inside the
 *     connection's `org_scope`. It never borrows a person's token.
 *   - A listing made with a person's token is returned to that person and
 *     not stored.
 *   - Failures are reported as a code; the provider's words stay in the log.
 */

import type { GitDiscoveryFailure } from '@ctxlayer/shared'
import type { Env } from '../env'
import { getGitConnectionById, type GitConnectionRow } from '../db/queries/git-connections'
import {
  listDiscoveringConnectionIds,
  listNewDiscoveredRepos,
  recordDiscoveryFailure,
  storeDiscoveredRepos
} from '../db/queries/git-discovery'
import { getAnyGitSourceOfConnection } from '../db/queries/git-sources'
import { errMessage } from '../util/errors'
import { resolveGitConnectionSharedToken, resolveGitReadToken } from './credentials'
import { listProviderRepos, type RepoListing } from './repo-listing'

export type DiscoveryOutcome =
  | { ok: true; via: 'shared' | 'user'; listing: RepoListing }
  | { ok: false; reason: GitDiscoveryFailure }

/** Map a thrown provider error (already a generic code) to what we report. */
export function classifyDiscoveryError(message: string): GitDiscoveryFailure {
  if (message === 'azure_scope_required') return 'scope_required'
  if (/_auth_failed$/.test(message)) return 'auth_failed'
  const status = /_api_error:(\d{3})$/.exec(message)?.[1]
  if (status === '401') return 'auth_failed'
  if (status === '403') return 'forbidden'
  if (status === '404') return 'not_found'
  return 'unreachable'
}

/**
 * List the repositories of a connection with the credential its read
 * strategy names: the shared token, or `userId`'s own.
 */
export async function listConnectionRepos(
  env: Env,
  connection: GitConnectionRow,
  opts: { userId?: string }
): Promise<DiscoveryOutcome> {
  const source = await getAnyGitSourceOfConnection(env, connection.id)
  const via = connection.read_strategy === 'shared_bearer' ? 'shared' : 'user'
  let token: string | null
  try {
    // A connection without repos can still list with its shared token. A
    // person's token is reached through a repo, so that waits for the first.
    if (via === 'shared') token = await resolveGitConnectionSharedToken(env, connection.id)
    else token = source ? await resolveGitReadToken(env, source, { userId: opts.userId }) : null
  } catch (err) {
    console.error(`[git-discovery] ${connection.slug}: token: ${errMessage(err)}`)
    return { ok: false, reason: 'auth_failed' }
  }
  if (!token) return { ok: false, reason: 'no_credential' }
  // Azure DevOps cannot list across organizations; without a scope, use the
  // organization its repos are already in.
  const scope =
    connection.org_scope || (connection.provider === 'azure' ? (source?.owner ?? '') : '')
  try {
    const listing = await listProviderRepos(
      { provider: connection.provider, baseUrl: connection.base_url },
      token,
      scope
    )
    return { ok: true, via, listing }
  } catch (err) {
    const message = errMessage(err)
    console.error(`[git-discovery] ${connection.slug}: ${message}`)
    return { ok: false, reason: classifyDiscoveryError(message) }
  }
}

/** Remember a shared-token listing (archived repositories are not offered). */
export async function storeListing(
  env: Env,
  connection: GitConnectionRow,
  listing: RepoListing
): Promise<void> {
  await storeDiscoveredRepos(
    env,
    connection.id,
    listing.repos.filter((r) => !r.archived),
    {
      baseline: connection.discovered_at === null,
      complete: listing.complete,
      nowSec: Math.floor(Date.now() / 1000)
    }
  )
}

export interface ScheduledDiscoverySummary {
  connections: number
  failed: number
  /** Repositories waiting to be added or dismissed, across connections. */
  newRepos: number
}

/** The hourly job: every connection that opted in, shared token, in scope. */
export async function runScheduledDiscovery(env: Env): Promise<ScheduledDiscoverySummary> {
  const ids = await listDiscoveringConnectionIds(env)
  const summary: ScheduledDiscoverySummary = { connections: ids.length, failed: 0, newRepos: 0 }
  for (const id of ids) {
    const connection = await getGitConnectionById(env, id)
    if (!connection) continue
    const outcome = await listConnectionRepos(env, connection, {})
    if (!outcome.ok) {
      summary.failed++
      await recordDiscoveryFailure(env, id, outcome.reason)
      continue
    }
    await storeListing(env, connection, outcome.listing)
    summary.newRepos += (await listNewDiscoveredRepos(env, id)).length
  }
  return summary
}
