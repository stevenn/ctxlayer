/**
 * Admin REST for `git_connections` — one provider host plus everything about
 * signing in to it: credential strategies, the shared token, the static
 * OAuth client and who may use it. Every repo on the connection shares these,
 * so they are edited here and nowhere else.
 *
 * A connection can be made on its own (POST) or along with its first repo
 * (`createGitSource`). It is only ever removed here (DELETE), which takes its
 * repos, tokens and access rules with it; deleting a repo leaves it alone.
 */

import { Hono } from 'hono'
import {
  CreateGitConnectionRequest,
  GitOAuthConfigRequest,
  GitSetCredentialRequest,
  ReplaceVisibilityRequest,
  UpdateGitConnectionRequest,
  isSameOrigin,
  slugifyBody
} from '@ctxlayer/shared'
import type { Env } from '../env'
import { requireAdmin, type AuthedVariables } from '../auth/middleware'
import { requireCsrf } from '../auth/csrf'
import {
  clearOtherGitSyncIdentities,
  createGitConnection,
  deleteGitConnection,
  deleteGitConnectionSharedCredential,
  getGitConnectionById,
  gitConnectionAdminRow,
  listGitConnectionRepos,
  listGitConnections,
  patchGitConnection,
  replaceGitConnectionVisibility,
  setGitConnectionAuthConfig,
  upsertGitConnectionSharedCredential
} from '../db/queries/git-connections'
import { resetGitDiscovery } from '../db/queries/git-discovery'
import { isUniqueViolation } from '../db/queries/util'
import {
  clearDanglingGitSyncIdentities,
  deleteGitOAuthCredentialsForConnection
} from '../db/queries/git-sources'
import { parseGitAuthConfig } from '../git/git-oauth'
import { clientSecretNeedsReentry } from '../upstream/admin-config'
import { seal, sealedToString } from '../crypto/aead'
import { audit } from '../audit/log'
import { notFound, parseJsonBody } from './respond'

export const adminGitConnectionsRoute = new Hono<{ Bindings: Env; Variables: AuthedVariables }>()
adminGitConnectionsRoute.use('*', requireAdmin)
adminGitConnectionsRoute.use('*', requireCsrf)

adminGitConnectionsRoute.get('/', async (c) => {
  const userId = c.get('user').userId
  const rows = await listGitConnections(c.env)
  const hydrated = await Promise.all(rows.map((r) => gitConnectionAdminRow(c.env, r.id, userId)))
  return c.json(hydrated.filter((x) => x !== null))
})

adminGitConnectionsRoute.get('/:id', async (c) => {
  const row = await gitConnectionAdminRow(c.env, c.req.param('id'), c.get('user').userId)
  if (!row) return notFound(c)
  return c.json(row)
})

const SLUG_TRIES = 9

/**
 * Make a connection with no repositories. Nothing is contacted: the token or
 * sign-in app is added on its page, and "Test connection" checks it there.
 */
adminGitConnectionsRoute.post('/', async (c) => {
  const parsed = await parseJsonBody(c, CreateGitConnectionRequest)
  if (!parsed.ok) return parsed.res
  const input = parsed.data
  // Self-loop guard: base URL must not be this ctxlayer deployment.
  if (input.baseUrl && isSameOrigin(input.baseUrl, c.env.PUBLIC_BASE_URL)) {
    return c.json({ error: 'self_loop', message: 'URL must not point at this ctxlayer instance' }, 400)
  }
  const actorId = c.get('user').userId
  const body = slugifyBody(input.displayName, 80)
  // `conn-<name>`, then `conn-<name>-2` … when the slug is taken.
  for (let n = 1; n <= SLUG_TRIES; n++) {
    try {
      const row = await createGitConnection(c.env, {
        slug: n === 1 ? `conn-${body}` : `conn-${body}-${n}`,
        displayName: input.displayName.trim(),
        provider: input.provider,
        baseUrl: input.baseUrl ?? null,
        readStrategy: input.readStrategy,
        writeStrategy: input.writeStrategy,
        orgScope: (input.orgScope ?? '').trim().replace(/^\/+|\/+$/g, ''),
        createdBy: actorId
      })
      await audit(c.env, {
        actorId,
        action: 'git_connection.create',
        target: row.id,
        meta: { slug: row.slug, provider: row.provider }
      })
      return c.json(await gitConnectionAdminRow(c.env, row.id, actorId), 201)
    } catch (err) {
      if (!isUniqueViolation(err)) throw err
    }
  }
  return c.json({ error: 'slug_taken' }, 409)
})

/**
 * Delete a connection with its repos, tokens and access rules. Docs mirrored
 * from those repos stay in the library as ordinary docs. A connection that
 * still has repos needs `?repos=delete`, so a bare DELETE cannot take a
 * mirror down by accident.
 */
adminGitConnectionsRoute.delete('/:id', async (c) => {
  const id = c.req.param('id')
  const row = await getGitConnectionById(c.env, id)
  if (!row) return notFound(c)
  const repos = await listGitConnectionRepos(c.env, id)
  if (repos.length > 0 && c.req.query('repos') !== 'delete') {
    return c.json({ error: 'has_repos', repos: repos.length }, 409)
  }
  await deleteGitConnection(c.env, id)
  const actorId = c.get('user').userId
  for (const r of repos) {
    await audit(c.env, {
      actorId,
      action: 'git_source.delete',
      target: r.id,
      meta: { slug: r.slug, reason: 'connection_deleted' }
    })
  }
  await audit(c.env, {
    actorId,
    action: 'git_connection.delete',
    target: id,
    meta: { slug: row.slug, repos: repos.length }
  })
  return new Response(null, { status: 204 })
})

adminGitConnectionsRoute.patch('/:id', async (c) => {
  const id = c.req.param('id')
  const before = await getGitConnectionById(c.env, id)
  if (!before) return notFound(c)
  const parsed = await parseJsonBody(c, UpdateGitConnectionRequest)
  if (!parsed.ok) return parsed.res
  const patch = parsed.data
  if (patch.orgScope !== undefined) patch.orgScope = patch.orgScope.trim().replace(/^\/+|\/+$/g, '')

  // The hourly check for new repositories runs unattended, so it is only
  // allowed where that is safe: with the shared token (never a person's),
  // and inside one named account.
  const readStrategy = patch.readStrategy ?? before.read_strategy
  const orgScope = patch.orgScope ?? before.org_scope
  if (patch.discoverNewRepos === true) {
    if (readStrategy !== 'shared_bearer') return c.json({ error: 'shared_token_required' }, 400)
    if (!orgScope) return c.json({ error: 'scope_required' }, 400)
  } else if (before.discover_new === 1 && (readStrategy !== 'shared_bearer' || !orgScope)) {
    // The change takes away what the check depends on: it goes off with it.
    patch.discoverNewRepos = false
  }

  await patchGitConnection(c.env, id, patch)
  // Another account: what was seen in the old one says nothing about it.
  if (patch.orgScope !== undefined && patch.orgScope !== before.org_scope) {
    await resetGitDiscovery(c.env, id)
  }
  const actorId = c.get('user').userId
  await audit(c.env, {
    actorId,
    action: 'git_connection.update',
    target: id,
    meta: { slug: before.slug, fields: Object.keys(patch) }
  })

  // A scheduled sync runs with ONE admin's personal token, which they offered
  // for a repo read the way it was. If someone else changes how the
  // connection reads, that consent no longer covers it: drop those
  // designations (the designees can re-arm them).
  if (patch.readStrategy !== undefined && patch.readStrategy !== before.read_strategy) {
    for (const cleared of await clearOtherGitSyncIdentities(c.env, id, actorId)) {
      await audit(c.env, {
        actorId,
        action: 'git_source.sync_identity_clear',
        target: cleared.id,
        meta: { slug: cleared.slug, reason: 'read_target_changed', designee: cleared.designee }
      })
    }
  }
  return new Response(null, { status: 204 })
})

adminGitConnectionsRoute.put('/:id/visibility', async (c) => {
  const id = c.req.param('id')
  const row = await getGitConnectionById(c.env, id)
  if (!row) return notFound(c)
  const parsed = await parseJsonBody(c, ReplaceVisibilityRequest)
  if (!parsed.ok) return parsed.res
  await replaceGitConnectionVisibility(c.env, id, parsed.data.rules)
  await audit(c.env, {
    actorId: c.get('user').userId,
    action: 'git_connection.visibility_set',
    target: id,
    meta: { slug: row.slug, rules: parsed.data.rules.length }
  })
  return new Response(null, { status: 204 })
})

/**
 * Set / replace the org-level token. When the connection reads with it, kick
 * a sync of every enabled repo so docs appear without a separate click.
 * Never logs the token.
 */
adminGitConnectionsRoute.put('/:id/shared-credentials', async (c) => {
  const id = c.req.param('id')
  const row = await getGitConnectionById(c.env, id)
  if (!row) return notFound(c)
  const parsed = await parseJsonBody(c, GitSetCredentialRequest)
  if (!parsed.ok) return parsed.res
  const actor = c.get('user')
  const sealed = await seal(parsed.data.token, c.env.ENCRYPTION_KEY)
  await upsertGitConnectionSharedCredential(c.env, id, {
    ciphertext: sealed.ciphertext,
    iv: sealed.iv,
    keyVersion: sealed.keyVersion,
    createdBy: actor.userId
  })
  await audit(c.env, {
    actorId: actor.userId,
    action: 'git_connection.shared_token_set',
    target: id,
    meta: { slug: row.slug }
  })
  if (row.read_strategy === 'shared_bearer') {
    const repos = (await listGitConnectionRepos(c.env, id)).filter((r) => r.enabled === 1)
    c.executionCtx.waitUntil(
      (async () => {
        for (const r of repos) await c.env.GIT_SYNC_QUEUE.send({ sourceId: r.id })
      })().catch((err) => console.error('git-sync enqueue (post-credential) failed', err))
    )
  }
  return new Response(null, { status: 204 })
})

adminGitConnectionsRoute.delete('/:id/shared-credentials', async (c) => {
  const id = c.req.param('id')
  const row = await getGitConnectionById(c.env, id)
  if (!row) return notFound(c)
  await deleteGitConnectionSharedCredential(c.env, id)
  await audit(c.env, {
    actorId: c.get('user').userId,
    action: 'git_connection.shared_token_clear',
    target: id,
    meta: { slug: row.slug }
  })
  return new Response(null, { status: 204 })
})

/**
 * Configure the static (pre-registered) OAuth client so users can connect by
 * signing in instead of pasting a PAT. The write-only `clientSecret` is
 * sealed into `clientSecretCiphertext` and stripped; on edit with no new
 * secret the existing sealed value is carried forward. The whole auth_config
 * column is replaced, and the read path redacts the ciphertext.
 */
adminGitConnectionsRoute.put('/:id/oauth', async (c) => {
  const id = c.req.param('id')
  const connection = await getGitConnectionById(c.env, id)
  if (!connection) return notFound(c)
  const parsed = await parseJsonBody(c, GitOAuthConfigRequest)
  if (!parsed.ok) return parsed.res
  const input = parsed.data
  if ([input.tokenUrl, input.authorizeUrl].some((u) => isSameOrigin(u, c.env.PUBLIC_BASE_URL))) {
    return c.json({ error: 'self_loop', message: 'URL must not point at this ctxlayer instance' }, 400)
  }

  const current = parseGitAuthConfig(connection.auth_config)
  if (clientSecretNeedsReentry(current.oauth, input)) {
    return c.json(
      {
        error: 'client_secret_required',
        message: 'The token URL moved to another host — enter the client secret again'
      },
      400
    )
  }
  let clientSecretCiphertext = current.oauth?.clientSecretCiphertext
  if (input.clientSecret) {
    clientSecretCiphertext = sealedToString(await seal(input.clientSecret, c.env.ENCRYPTION_KEY))
  }
  const authConfig = {
    ...current,
    oauth: {
      clientId: input.clientId,
      authorizeUrl: input.authorizeUrl,
      tokenUrl: input.tokenUrl,
      scopes: input.scopes,
      ...(clientSecretCiphertext ? { clientSecretCiphertext } : {})
    }
  }
  await setGitConnectionAuthConfig(c.env, id, JSON.stringify(authConfig))
  // Refresh tokens issued by the old token endpoint must not be posted to a
  // new one: drop every user's OAuth bundle (PATs are untouched) and any
  // scheduled sync that was running on one.
  const priorTokenUrl = current.oauth?.tokenUrl
  const moved = !!priorTokenUrl && !isSameOrigin(priorTokenUrl, input.tokenUrl)
  const credentialsCleared = moved ? await deleteGitOAuthCredentialsForConnection(c.env, id) : 0
  if (moved) await clearDanglingGitSyncIdentities(c.env)
  await audit(c.env, {
    actorId: c.get('user').userId,
    action: 'git_connection.oauth_config',
    target: id,
    meta: {
      slug: connection.slug,
      clientId: input.clientId,
      ...(moved ? { credentialsCleared } : {})
    }
  })
  return new Response(null, { status: 204 })
})

adminGitConnectionsRoute.delete('/:id/oauth', async (c) => {
  const id = c.req.param('id')
  const row = await getGitConnectionById(c.env, id)
  if (!row) return notFound(c)
  await setGitConnectionAuthConfig(c.env, id, null)
  await audit(c.env, {
    actorId: c.get('user').userId,
    action: 'git_connection.oauth_clear',
    target: id,
    meta: { slug: row.slug }
  })
  return new Response(null, { status: 204 })
})
