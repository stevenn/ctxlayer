/**
 * Admin REST for `git_sources` — the repos (+ scheduled-sync identity,
 * manual sync). How a repo authenticates is its connection's business:
 * tokens, the sign-in app, strategies and visibility are edited through
 * admin-git-connections.ts. Mirrors admin-upstreams.ts: requireAdmin + requireCsrf
 * on every route, slug-unique → 409, hydrate via gitAdminRowFor.
 *
 * Sync is enqueued (not run inline) so a large repo can't time out the
 * request; the row's last_sync_* fields update once the queue consumer
 * finishes, and the SPA re-fetches.
 */

import { Hono } from 'hono'
import {
  CreateGitSourceRequest,
  UpdateGitSourceRequest,
  isSameOrigin
} from '@ctxlayer/shared'
import type { Env } from '../env'
import { requireAdmin, type AuthedVariables } from '../auth/middleware'
import { requireCsrf } from '../auth/csrf'
import {
  createGitSource,
  deleteGitSource,
  getGitSourceById,
  gitAdminRowFor,
  hasGitUserCredential,
  listGitDocPaths,
  listGitSources,
  patchGitSource,
  setGitSyncIdentity,
  type GitSourceRow
} from '../db/queries/git-sources'
import { getGitConnectionById } from '../db/queries/git-connections'
import { setDocProductTag } from '../db/queries/doc-tags'
import { audit } from '../audit/log'
import { notFound, parseJsonBody } from './respond'
import { isUniqueViolation } from '../db/queries/util'

export const adminGitSourcesRoute = new Hono<{ Bindings: Env; Variables: AuthedVariables }>()
adminGitSourcesRoute.use('*', requireAdmin)
adminGitSourcesRoute.use('*', requireCsrf)

adminGitSourcesRoute.get('/', async (c) => {
  const userId = c.get('user').userId
  const rows = await listGitSources(c.env)
  const hydrated = await Promise.all(rows.map((r) => gitAdminRowFor(c.env, r.id, userId)))
  return c.json(hydrated.filter((x) => x !== null))
})

adminGitSourcesRoute.get('/:id', async (c) => {
  const row = await gitAdminRowFor(c.env, c.req.param('id'), c.get('user').userId)
  if (!row) return notFound(c)
  return c.json(row)
})

adminGitSourcesRoute.post('/', async (c) => {
  const parsed = await parseJsonBody(c, CreateGitSourceRequest)
  if (!parsed.ok) return parsed.res
  const input = parsed.data
  // GitHub/Azure address repos by owner; reject early with a clear code.
  if ((input.provider === 'github' || input.provider === 'azure') && !input.owner) {
    return c.json({ error: 'owner_required' }, 400)
  }
  // Self-loop guard: base URL must not be this ctxlayer deployment.
  if (input.baseUrl && isSameOrigin(input.baseUrl, c.env.PUBLIC_BASE_URL)) {
    return c.json({ error: 'self_loop', message: 'URL must not point at this ctxlayer instance' }, 400)
  }
  // Attach mode: a repo joining an existing connection inherits its auth +
  // base URL, and must be on the same provider.
  if (input.connectionId) {
    const connection = await getGitConnectionById(c.env, input.connectionId)
    if (!connection) return c.json({ error: 'connection_not_found' }, 400)
    if (connection.provider !== input.provider) {
      return c.json({ error: 'provider_mismatch', message: `connection is ${connection.provider}` }, 400)
    }
    input.baseUrl = connection.base_url ?? undefined
    // …and its credential strategies, which are the connection's alone.
    input.readStrategy = connection.read_strategy
    input.writeStrategy = connection.write_strategy
  }
  try {
    const row = await createGitSource(c.env, { ...input, createdBy: c.get('user').userId })
    await audit(c.env, {
      actorId: c.get('user').userId,
      action: 'git_source.create',
      target: row.id,
      meta: { slug: row.slug }
    })
    const hydrated = await gitAdminRowFor(c.env, row.id, c.get('user').userId)
    return c.json(hydrated, 201)
  } catch (err) {
    if (isUniqueViolation(err)) return c.json({ error: 'slug_taken' }, 409)
    throw err
  }
})

adminGitSourcesRoute.patch('/:id', async (c) => {
  const id = c.req.param('id')
  const before = await getGitSourceById(c.env, id)
  if (!before) return notFound(c)
  const parsed = await parseJsonBody(c, UpdateGitSourceRequest)
  if (!parsed.ok) return parsed.res
  await patchGitSource(c.env, id, parsed.data)
  await audit(c.env, {
    actorId: c.get('user').userId,
    action: 'git_source.update',
    target: id,
    meta: { fields: Object.keys(parsed.data) }
  })

  // The scheduled sync runs with ONE admin's personal token, which they
  // offered for this repo as it was. If someone else changes what is read
  // (another repo, branch or path), that consent no
  // longer covers it: the cron would import whatever the designee can see as
  // org-readable docs. Drop the designation; they can re-arm it.
  const actorId = c.get('user').userId
  if (before.sync_as_user_id && before.sync_as_user_id !== actorId && readTargetChanged(before, parsed.data)) {
    await setGitSyncIdentity(c.env, id, null)
    await audit(c.env, {
      actorId,
      action: 'git_source.sync_identity_clear',
      target: id,
      meta: { slug: before.slug, reason: 'read_target_changed', designee: before.sync_as_user_id }
    })
  }

  // Product changed → re-tag every synced doc + reindex so search scope
  // reflects the new product. Done in the background; the admin gets 204
  // immediately. (Sync-time tagging only touches changed files, so a
  // product change needs this sweep to reach unchanged docs.)
  if (parsed.data.productId !== undefined && parsed.data.productId !== before.product_id) {
    const newProduct = parsed.data.productId
    c.executionCtx.waitUntil(
      (async () => {
        const docs = await listGitDocPaths(c.env, id)
        for (const d of docs) {
          await setDocProductTag(c.env, d.id, newProduct)
          await c.env.DOC_REINDEX_QUEUE.send({
            docId: d.id,
            revisionId: d.git_commit_sha ?? 'retag',
            source: 'git'
          })
        }
      })().catch((e) => console.error('git product retag failed', e))
    )
  }
  return new Response(null, { status: 204 })
})

adminGitSourcesRoute.delete('/:id', async (c) => {
  const id = c.req.param('id')
  const row = await getGitSourceById(c.env, id)
  await deleteGitSource(c.env, id)
  if (row) {
    await audit(c.env, {
      actorId: c.get('user').userId,
      action: 'git_source.delete',
      target: id,
      meta: { slug: row.slug }
    })
  }
  return new Response(null, { status: 204 })
})

/**
 * Self-designate the SCHEDULED sync identity: the hourly cron may act with
 * MY stored git credential for this source's user_* read strategy. Strictly
 * self-service — there is no way to point the schedule at someone else's
 * tokens (that would be the confused-deputy shape the proxy avoids
 * everywhere else). Requires the caller to actually have a connected
 * credential for the source's connection, so a designation can't be armed
 * dead. DELETE clears the designation (any admin; clearing acts as no one).
 */
adminGitSourcesRoute.put('/:id/sync-identity', async (c) => {
  const id = c.req.param('id')
  const row = await getGitSourceById(c.env, id)
  if (!row) return notFound(c)
  const actor = c.get('user')
  if (!(await hasGitUserCredential(c.env, actor.userId, id))) {
    return c.json(
      { error: 'not_connected', message: 'Connect your own credential for this source first' },
      400
    )
  }
  await setGitSyncIdentity(c.env, id, actor.userId)
  await audit(c.env, {
    actorId: actor.userId,
    action: 'git_source.sync_identity_set',
    target: id,
    meta: { slug: row.slug }
  })
  return new Response(null, { status: 204 })
})

adminGitSourcesRoute.delete('/:id/sync-identity', async (c) => {
  const id = c.req.param('id')
  const row = await getGitSourceById(c.env, id)
  if (!row) return notFound(c)
  await setGitSyncIdentity(c.env, id, null)
  await audit(c.env, {
    actorId: c.get('user').userId,
    action: 'git_source.sync_identity_clear',
    target: id,
    meta: { slug: row.slug }
  })
  return new Response(null, { status: 204 })
})

/**
 * Manual "Sync now". Enqueues one git-sync message carrying the calling
 * admin's id (so user_* read strategies resolve their token). Returns
 * 202; the SPA re-fetches the row to see updated last_sync_* fields.
 */
adminGitSourcesRoute.post('/:id/sync', async (c) => {
  const id = c.req.param('id')
  if (!(await getGitSourceById(c.env, id))) return notFound(c)
  await c.env.GIT_SYNC_QUEUE.send({ sourceId: id, userId: c.get('user').userId })
  return c.json({ queued: true }, 202)
})

/** Fields that decide WHAT a sync reads. (HOW is the connection's: see its PATCH.) */
const READ_TARGET_FIELDS = [
  ['owner', 'owner'],
  ['project', 'project'],
  ['repo', 'repo'],
  ['branch', 'branch'],
  ['pathPrefix', 'path_prefix']
] as const

/** True when a PATCH actually changes one of them (not merely re-sends it). */
function readTargetChanged(before: GitSourceRow, patch: UpdateGitSourceRequest): boolean {
  return READ_TARGET_FIELDS.some(([key, column]) => {
    const next = patch[key]
    return next !== undefined && next !== before[column]
  })
}
