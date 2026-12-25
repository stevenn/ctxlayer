import { createExecutionContext, env } from 'cloudflare:test'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { AdminGitConnectionRow } from '@ctxlayer/shared'
import { app } from '../../src/app'
import { signSession } from '../../src/auth/session'
import type { Env } from '../../src/env'
import {
  createGitSource,
  getGitSourceById,
  setGitSyncIdentity,
  upsertGitUserCredential
} from '../../src/db/queries/git-sources'

/**
 * The connection is the one place that says how its repos authenticate
 * (migration 0054): strategies, the shared token and visibility are edited
 * on it and every repo follows.
 */

const queued: string[] = []
const BASE = 'https://ctxlayer-gitconn.test'
const SESSION_SECRET = 'gitconn-integration-secret'
const CSRF = 'csrf-gitconn'
// 32 random bytes, base64 — fixed so sealing is deterministic in the test.
const KEY = 'JxQK0aw3pPRtKwhsoa3J9wQVcYAvkjbqcCpPjC4Sh7M='

const testEnv = {
  ...(env as unknown as Record<string, unknown>),
  PUBLIC_BASE_URL: BASE,
  SESSION_COOKIE_SECRET: SESSION_SECRET,
  ENCRYPTION_KEY: KEY,
  GIT_SYNC_QUEUE: { send: async (m: { sourceId: string }) => void queued.push(m.sourceId) }
} as unknown as Env

const sealed = { ciphertext: new Uint8Array([1]), iv: new Uint8Array([2]), keyVersion: 1 }

async function seedUser(id: string): Promise<void> {
  await testEnv.DB.prepare(
    `INSERT INTO users (id, email, idp, idp_sub, role, created_at)
     VALUES (?1, ?2, 'github', ?1, 'admin', 0)`
  )
    .bind(id, `${id}@gc.test`)
    .run()
}

async function call(as: string, method: string, path: string, body?: unknown): Promise<Response> {
  const cookie = await signSession({ userId: as, role: 'admin', epoch: 0 }, SESSION_SECRET)
  return app.request(
    `${BASE}${path}`,
    {
      method,
      headers: {
        cookie: `__Host-ctx_session=${cookie}; __Host-ctx_csrf=${CSRF}`,
        origin: BASE,
        'x-csrf': CSRF,
        'content-type': 'application/json'
      },
      body: body === undefined ? undefined : JSON.stringify(body)
    },
    testEnv,
    createExecutionContext()
  )
}

async function seedRepo(slug: string, connectionId?: string) {
  return createGitSource(testEnv, {
    slug,
    displayName: slug,
    provider: 'github',
    owner: 'acme',
    repo: slug,
    connectionId,
    createdBy: 'gc-alice'
  })
}

describe('admin git connections', () => {
  beforeEach(async () => {
    await seedUser('gc-alice')
    await seedUser('gc-bob')
  })
  afterEach(async () => {
    await testEnv.DB.batch([
      testEnv.DB.prepare(`DELETE FROM git_connections`),
      testEnv.DB.prepare(`DELETE FROM git_sources`),
      testEnv.DB.prepare(`DELETE FROM audit_log WHERE actor_id LIKE 'gc-%'`),
      testEnv.DB.prepare(`DELETE FROM users WHERE id LIKE 'gc-%'`)
    ])
  })

  it('lists a connection with the repos under it', async () => {
    const a = await seedRepo('repo-gc-a')
    await seedRepo('repo-gc-b', a.connection_id)
    const res = await call('gc-alice', 'GET', '/api/admin/git-connections')
    expect(res.status).toBe(200)
    const rows = (await res.json()) as AdminGitConnectionRow[]
    expect(rows).toHaveLength(1)
    expect(rows[0]?.repos.map((r) => r.slug)).toEqual(['repo-gc-a', 'repo-gc-b'])
    expect(rows[0]?.readStrategy).toBe('shared_bearer')
    expect(rows[0]?.oauthRedirectUri).toBe(`${BASE}/api/git-sources/oauth/callback`)
  })

  it('a strategy set on the connection is what every repo reads with', async () => {
    const a = await seedRepo('repo-gc-a')
    const b = await seedRepo('repo-gc-b', a.connection_id)
    const res = await call('gc-alice', 'PATCH', `/api/admin/git-connections/${a.connection_id}`, {
      readStrategy: 'user_oauth',
      displayName: 'Acme GitHub'
    })
    expect(res.status).toBe(204)
    expect((await getGitSourceById(testEnv, a.id))?.read_strategy).toBe('user_oauth')
    expect((await getGitSourceById(testEnv, b.id))?.read_strategy).toBe('user_oauth')
  })

  it('a repo edit can no longer change how it authenticates', async () => {
    const a = await seedRepo('repo-gc-a')
    const res = await call('gc-alice', 'PATCH', `/api/admin/git-sources/${a.id}`, {
      readStrategy: 'user_oauth',
      displayName: 'Renamed'
    })
    expect(res.status).toBe(204)
    const row = await getGitSourceById(testEnv, a.id)
    expect(row?.display_name).toBe('Renamed')
    expect(row?.read_strategy).toBe('shared_bearer')
  })

  it('changing how the connection reads drops other admins’ sync designations', async () => {
    const a = await seedRepo('repo-gc-a')
    const b = await seedRepo('repo-gc-b', a.connection_id)
    await upsertGitUserCredential(testEnv, 'gc-bob', a.id, { ...sealed, kind: 'oauth' })
    await setGitSyncIdentity(testEnv, a.id, 'gc-bob')
    await setGitSyncIdentity(testEnv, b.id, 'gc-alice')

    await call('gc-alice', 'PATCH', `/api/admin/git-connections/${a.connection_id}`, {
      readStrategy: 'user_bearer'
    })
    expect((await getGitSourceById(testEnv, a.id))?.sync_as_user_id).toBeNull()
    // The admin making the change keeps their own.
    expect((await getGitSourceById(testEnv, b.id))?.sync_as_user_id).toBe('gc-alice')
  })

  it('stores the shared token and access rules on the connection', async () => {
    const a = await seedRepo('repo-gc-a')
    const b = await seedRepo('repo-gc-b', a.connection_id)
    const path = `/api/admin/git-connections/${a.connection_id}`
    queued.length = 0
    expect((await call('gc-alice', 'PUT', `${path}/shared-credentials`, { token: 't' })).status).toBe(204)
    // Every repo on the connection is synced with the new token.
    await new Promise((r) => setTimeout(r, 20))
    expect(queued.sort()).toEqual([a.id, b.id].sort())
    const rules = { rules: [{ scopeKind: 'everyone', scopeId: null }] }
    expect((await call('gc-alice', 'PUT', `${path}/visibility`, rules)).status).toBe(204)

    const row = (await (await call('gc-alice', 'GET', path)).json()) as AdminGitConnectionRow
    expect(row.sharedCredentialConfigured).toBe(true)
    expect(row.visibility).toEqual([{ scopeKind: 'everyone', scopeId: null }])

    expect((await call('gc-alice', 'DELETE', `${path}/shared-credentials`)).status).toBe(204)
    const after = (await (await call('gc-alice', 'GET', path)).json()) as AdminGitConnectionRow
    expect(after.sharedCredentialConfigured).toBe(false)
  })

  it('makes a connection on its own, with no repository', async () => {
    const res = await call('gc-alice', 'POST', '/api/admin/git-connections', {
      displayName: 'Acme on GitHub',
      provider: 'github',
      readStrategy: 'shared_bearer',
      writeStrategy: 'user_oauth',
      orgScope: '/acme/'
    })
    expect(res.status).toBe(201)
    const row = (await res.json()) as AdminGitConnectionRow
    expect(row).toMatchObject({
      slug: 'conn-acme-on-github',
      displayName: 'Acme on GitHub',
      provider: 'github',
      baseUrl: null,
      readStrategy: 'shared_bearer',
      writeStrategy: 'user_oauth',
      repos: [],
      sharedCredentialConfigured: false
    })
    expect(row.discovery.orgScope).toBe('acme')
    const listed = (await (
      await call('gc-alice', 'GET', '/api/admin/git-connections')
    ).json()) as AdminGitConnectionRow[]
    expect(listed.map((c) => c.id)).toEqual([row.id])

    // The same name again gets the next free slug.
    const again = await call('gc-alice', 'POST', '/api/admin/git-connections', {
      displayName: 'Acme on GitHub',
      provider: 'github'
    })
    expect(((await again.json()) as AdminGitConnectionRow).slug).toBe('conn-acme-on-github-2')
  })

  it('refuses a connection whose host is this deployment', async () => {
    const res = await call('gc-alice', 'POST', '/api/admin/git-connections', {
      displayName: 'Loop',
      provider: 'gitlab',
      baseUrl: BASE
    })
    expect(res.status).toBe(400)
    expect(await res.json()).toMatchObject({ error: 'self_loop' })
  })

  it('a repo can be added to a connection made on its own', async () => {
    const made = (await (
      await call('gc-alice', 'POST', '/api/admin/git-connections', {
        displayName: 'Empty',
        provider: 'github',
        readStrategy: 'user_oauth'
      })
    ).json()) as AdminGitConnectionRow
    const res = await call('gc-alice', 'POST', '/api/admin/git-sources', {
      slug: 'repo-gc-first',
      displayName: 'First',
      provider: 'github',
      owner: 'acme',
      repo: 'first',
      connectionId: made.id
    })
    expect(res.status).toBe(201)
    const repo = (await res.json()) as { id: string }
    expect(await getGitSourceById(testEnv, repo.id)).toMatchObject({
      connection_id: made.id,
      read_strategy: 'user_oauth'
    })
  })

  it('deletes an empty connection, and one with repos only when told to', async () => {
    const a = await seedRepo('repo-gc-a')
    const b = await seedRepo('repo-gc-b', a.connection_id)
    const path = `/api/admin/git-connections/${a.connection_id}`
    await call('gc-alice', 'PUT', `${path}/shared-credentials`, { token: 't' })
    await upsertGitUserCredential(testEnv, 'gc-bob', a.id, { ...sealed, kind: 'bearer' })

    // A bare DELETE cannot take the repositories down by accident.
    const refused = await call('gc-alice', 'DELETE', path)
    expect(refused.status).toBe(409)
    expect(await refused.json()).toEqual({ error: 'has_repos', repos: 2 })
    expect(await getGitSourceById(testEnv, a.id)).not.toBeNull()

    expect((await call('gc-alice', 'DELETE', `${path}?repos=delete`)).status).toBe(204)
    expect((await call('gc-alice', 'GET', path)).status).toBe(404)
    expect(await getGitSourceById(testEnv, a.id)).toBeNull()
    expect(await getGitSourceById(testEnv, b.id)).toBeNull()
    // Tokens go with it: the shared one and every person's.
    const left = await testEnv.DB.prepare(
      `SELECT (SELECT COUNT(*) FROM git_shared_credentials) +
              (SELECT COUNT(*) FROM git_user_credentials) AS n`
    ).first<{ n: number }>()
    expect(left?.n).toBe(0)
    const actions = await testEnv.DB.prepare(
      `SELECT action FROM audit_log WHERE actor_id = 'gc-alice' AND target = ?1`
    )
      .bind(a.connection_id)
      .all<{ action: string }>()
    expect(actions.results.map((r) => r.action)).toContain('git_connection.delete')

    const empty = (await (
      await call('gc-alice', 'POST', '/api/admin/git-connections', {
        displayName: 'Empty',
        provider: 'github'
      })
    ).json()) as AdminGitConnectionRow
    expect((await call('gc-alice', 'DELETE', `/api/admin/git-connections/${empty.id}`)).status).toBe(204)
    expect((await call('gc-alice', 'DELETE', `/api/admin/git-connections/${empty.id}`)).status).toBe(404)
  })

  it('answers 404 for a connection that does not exist', async () => {
    expect((await call('gc-alice', 'GET', '/api/admin/git-connections/nope')).status).toBe(404)
    expect((await call('gc-alice', 'PATCH', '/api/admin/git-connections/nope', {})).status).toBe(404)
  })
})
