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

  it('answers 404 for a connection that does not exist', async () => {
    expect((await call('gc-alice', 'GET', '/api/admin/git-connections/nope')).status).toBe(404)
    expect((await call('gc-alice', 'PATCH', '/api/admin/git-connections/nope', {})).status).toBe(404)
  })
})
