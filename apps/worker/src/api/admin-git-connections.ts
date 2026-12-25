/**
 * Admin REST for `git_connections` — one provider host plus everything about
 * signing in to it: credential strategies, the shared token, the static
 * OAuth client and who may use it. Every repo on the connection shares these,
 * so they are edited here and nowhere else.
 *
 * A connection is made with its first repo and removed with its last (see
 * `createGitSource` / `deleteGitSource`), so there is no create or delete
 * here: an empty connection would be a stored token nobody is looking at.
 */

import { Hono } from 'hono'
import {
  GitOAuthConfigRequest,
  GitSetCredentialRequest,
  ReplaceVisibilityRequest,
  UpdateGitConnectionRequest,
  isSameOrigin
} from '@ctxlayer/shared'
import type { Env } from '../env'
import { requireAdmin, type AuthedVariables } from '../auth/middleware'
import { requireCsrf } from '../auth/csrf'
import {
  clearOtherGitSyncIdentities,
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
