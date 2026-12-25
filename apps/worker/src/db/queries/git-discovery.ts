/**
 * D1 for repo discovery on a git connection: what a stored listing saw
 * (`git_discovered_repos`) and the run stamps on `git_connections`.
 *
 * Only listings made with the connection's SHARED token are stored. A
 * listing made with one admin's personal token shows what that person can
 * see, and is not kept where other admins would read it.
 */

import type { GitDiscoveryFailure } from '@ctxlayer/shared'
import type { Env } from '../../env'

export interface DiscoveredRepoInput {
  owner: string
  project: string
  repo: string
  defaultBranch: string
}

export interface NewDiscoveredRepoRow {
  owner: string
  project: string
  repo: string
  default_branch: string
  first_seen_at: number
}

const BATCH = 50

/**
 * Record a successful listing. `baseline` (the connection's first stored run)
 * marks everything as already known, so only repositories that appear LATER
 * count as new. A complete listing also drops rows it no longer contains.
 */
export async function storeDiscoveredRepos(
  env: Env,
  connectionId: string,
  repos: DiscoveredRepoInput[],
  opts: { baseline: boolean; complete: boolean; nowSec: number }
): Promise<void> {
  const upsert = env.DB.prepare(
    `INSERT INTO git_discovered_repos
       (connection_id, owner, project, repo, default_branch, first_seen_at, last_seen_at, acknowledged_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6, ?7)
     ON CONFLICT (connection_id, owner, project, repo)
     DO UPDATE SET last_seen_at = ?6, default_branch = ?5`
  )
  const ack = opts.baseline ? opts.nowSec : null
  for (let i = 0; i < repos.length; i += BATCH) {
    await env.DB.batch(
      repos
        .slice(i, i + BATCH)
        .map((r) =>
          upsert.bind(connectionId, r.owner, r.project, r.repo, r.defaultBranch, opts.nowSec, ack)
        )
    )
  }
  const tail: D1PreparedStatement[] = [
    env.DB.prepare(
      `UPDATE git_connections SET discovered_at = ?2, discovery_error = NULL WHERE id = ?1`
    ).bind(connectionId, opts.nowSec)
  ]
  if (opts.complete) {
    tail.push(
      env.DB.prepare(
        `DELETE FROM git_discovered_repos WHERE connection_id = ?1 AND last_seen_at < ?2`
      ).bind(connectionId, opts.nowSec)
    )
  }
  await env.DB.batch(tail)
}

/** Record why a stored run failed (a code, never the provider's words). */
export async function recordDiscoveryFailure(
  env: Env,
  connectionId: string,
  reason: GitDiscoveryFailure
): Promise<void> {
  await env.DB.prepare(`UPDATE git_connections SET discovery_error = ?2 WHERE id = ?1`)
    .bind(connectionId, reason)
    .run()
}

/** Seen by a stored run, not dismissed, and not yet mirrored. Newest first. */
export async function listNewDiscoveredRepos(
  env: Env,
  connectionId: string
): Promise<NewDiscoveredRepoRow[]> {
  const res = await env.DB.prepare(
    `SELECT d.owner, d.project, d.repo, d.default_branch, d.first_seen_at
       FROM git_discovered_repos d
      WHERE d.connection_id = ?1 AND d.acknowledged_at IS NULL
        AND NOT EXISTS (
          SELECT 1 FROM git_sources s
           WHERE s.connection_id = d.connection_id
             AND lower(s.owner) = lower(d.owner)
             AND lower(s.project) = lower(d.project)
             AND lower(s.repo) = lower(d.repo))
      ORDER BY d.first_seen_at DESC, d.repo
      LIMIT 200`
  )
    .bind(connectionId)
    .all<NewDiscoveredRepoRow>()
  return res.results ?? []
}

/** Dismiss suggestions: they stay known, and stop being offered. */
export async function acknowledgeDiscoveredRepos(
  env: Env,
  connectionId: string,
  repos: Array<{ owner: string; project: string; repo: string }>,
  nowSec: number
): Promise<void> {
  const stmt = env.DB.prepare(
    `UPDATE git_discovered_repos SET acknowledged_at = ?5
      WHERE connection_id = ?1 AND owner = ?2 AND project = ?3 AND repo = ?4
        AND acknowledged_at IS NULL`
  )
  for (let i = 0; i < repos.length; i += BATCH) {
    await env.DB.batch(
      repos.slice(i, i + BATCH).map((r) => stmt.bind(connectionId, r.owner, r.project, r.repo, nowSec))
    )
  }
}

/**
 * Forget what was seen. Used when the scope changes: the next run looks at a
 * different account and has to take a fresh baseline there.
 */
export async function resetGitDiscovery(env: Env, connectionId: string): Promise<void> {
  await env.DB.batch([
    env.DB.prepare(`DELETE FROM git_discovered_repos WHERE connection_id = ?1`).bind(connectionId),
    env.DB.prepare(
      `UPDATE git_connections SET discovered_at = NULL, discovery_error = NULL WHERE id = ?1`
    ).bind(connectionId)
  ])
}

/** Connections the hourly job should look at. */
export async function listDiscoveringConnectionIds(env: Env): Promise<string[]> {
  const res = await env.DB.prepare(
    `SELECT id FROM git_connections
      WHERE discover_new = 1 AND read_strategy = 'shared_bearer' AND org_scope <> ''
      ORDER BY COALESCE(discovered_at, 0)`
  ).all<{ id: string }>()
  return (res.results ?? []).map((r) => r.id)
}
