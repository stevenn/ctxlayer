/**
 * Admin REST for repo discovery on a git connection — mounted beside
 * `admin-git-connections.ts` on the same prefix:
 *
 *   POST /:id/discover                  list what the connection can reach
 *                                       (also the "test this connection" call)
 *   POST /:id/repos                     mirror the picked repositories
 *   POST /:id/discovered/acknowledge    dismiss suggested new repositories
 *
 * Picking is the only way a discovered repository gets mirrored; see
 * `git/discovery.ts` for the guards.
 */

import { Hono } from 'hono'
import {
  GitAcknowledgeReposRequest,
  GitAddReposRequest,
  suggestSlug,
  type GitAddReposResponse,
  type GitDiscoverResponse,
  type GitRepoRef
} from '@ctxlayer/shared'
import type { Env } from '../env'
import { requireAdmin, type AuthedVariables } from '../auth/middleware'
import { requireCsrf } from '../auth/csrf'
import { getGitConnectionById, listGitConnectionRepos } from '../db/queries/git-connections'
import { acknowledgeDiscoveredRepos } from '../db/queries/git-discovery'
import { createGitSource, type GitSourceRow } from '../db/queries/git-sources'
import { isUniqueViolation } from '../db/queries/util'
import { listConnectionRepos, storeListing } from '../git/discovery'
import { audit } from '../audit/log'
import { notFound, parseJsonBody } from './respond'

export const adminGitDiscoveryRoute = new Hono<{ Bindings: Env; Variables: AuthedVariables }>()
adminGitDiscoveryRoute.use('*', requireAdmin)
adminGitDiscoveryRoute.use('*', requireCsrf)

const repoKey = (r: GitRepoRef) => `${r.owner}\n${r.project}\n${r.repo}`.toLowerCase()

adminGitDiscoveryRoute.post('/:id/discover', async (c) => {
  const id = c.req.param('id')
  const connection = await getGitConnectionById(c.env, id)
  if (!connection) return notFound(c)
  const outcome = await listConnectionRepos(c.env, connection, { userId: c.get('user').userId })
  if (!outcome.ok) {
    return c.json({ ok: false, reason: outcome.reason } satisfies GitDiscoverResponse)
  }
  // Only what the shared token sees is kept; a personal listing is the
  // caller's alone.
  if (outcome.via === 'shared') await storeListing(c.env, connection, outcome.listing)
  const have = new Set((await listGitConnectionRepos(c.env, id)).map(repoKey))
  return c.json({
    ok: true,
    via: outcome.via,
    account: outcome.listing.account,
    complete: outcome.listing.complete,
    repos: outcome.listing.repos.map((r) => ({ ...r, added: have.has(repoKey(r)) }))
  } satisfies GitDiscoverResponse)
})

const SLUG_TRIES = 9

/** `repo-<name>`, then `repo-<name>-2` … when the slug is taken. */
async function createWithFreeSlug(
  env: Env,
  input: Omit<Parameters<typeof createGitSource>[1], 'slug'>,
  name: string
): Promise<GitSourceRow | null> {
  for (let n = 1; n <= SLUG_TRIES; n++) {
    const slug = suggestSlug('gitSource', n === 1 ? name : `${name}-${n}`)
    try {
      return await createGitSource(env, { ...input, slug })
    } catch (err) {
      if (!isUniqueViolation(err)) throw err
    }
  }
  return null
}

adminGitDiscoveryRoute.post('/:id/repos', async (c) => {
  const id = c.req.param('id')
  const connection = await getGitConnectionById(c.env, id)
  if (!connection) return notFound(c)
  const parsed = await parseJsonBody(c, GitAddReposRequest)
  if (!parsed.ok) return parsed.res
  const actorId = c.get('user').userId
  const have = new Set((await listGitConnectionRepos(c.env, id)).map(repoKey))
  const result: GitAddReposResponse = { added: [], skipped: [] }
  const created: GitSourceRow[] = []
  for (const ref of parsed.data.repos) {
    // GitHub and Azure DevOps address a repository by owner.
    const needsOwner = connection.provider !== 'gitlab'
    if (have.has(repoKey(ref)) || (needsOwner && !ref.owner)) {
      result.skipped.push(ref)
      continue
    }
    have.add(repoKey(ref))
    // A GitLab `repo` is the full path; name the source after its last part.
    const name = ref.repo.split('/').pop() || ref.repo
    const row = await createWithFreeSlug(
      c.env,
      {
        displayName: name.slice(0, 120),
        provider: connection.provider,
        baseUrl: connection.base_url,
        connectionId: connection.id,
        owner: ref.owner,
        project: ref.project,
        repo: ref.repo,
        // Blank branch: the first sync takes the repository's default.
        productId: parsed.data.productId ?? null,
        readStrategy: connection.read_strategy,
        writeStrategy: connection.write_strategy,
        enabled: true,
        createdBy: actorId
      },
      name
    )
    if (!row) {
      result.skipped.push(ref)
      continue
    }
    created.push(row)
    result.added.push({ id: row.id, slug: row.slug, repo: ref.repo })
    await audit(c.env, {
      actorId,
      action: 'git_source.create',
      target: row.id,
      meta: { slug: row.slug, connection: connection.slug, via: 'repo_picker' }
    })
  }
  // With a shared token the first sync needs nobody; a personal strategy
  // waits for someone to choose whose connection the repo runs with.
  if (connection.read_strategy === 'shared_bearer' && created.length > 0) {
    c.executionCtx.waitUntil(
      (async () => {
        for (const r of created) await c.env.GIT_SYNC_QUEUE.send({ sourceId: r.id })
      })().catch((err) => console.error('git-sync enqueue (repo picker) failed', err))
    )
  }
  return c.json(result, 201)
})

adminGitDiscoveryRoute.post('/:id/discovered/acknowledge', async (c) => {
  const id = c.req.param('id')
  const connection = await getGitConnectionById(c.env, id)
  if (!connection) return notFound(c)
  const parsed = await parseJsonBody(c, GitAcknowledgeReposRequest)
  if (!parsed.ok) return parsed.res
  await acknowledgeDiscoveredRepos(c.env, id, parsed.data.repos, Math.floor(Date.now() / 1000))
  return new Response(null, { status: 204 })
})
