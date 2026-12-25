import { createExecutionContext, env } from 'cloudflare:test'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { app } from '../../src/app'
import { signSession } from '../../src/auth/session'
import type { Env } from '../../src/env'
import {
  acquireGitRefreshLease,
  createGitSource,
  getGitSharedCredential,
  getGitSourceById,
  hasGitUserCredential,
  setGitSyncIdentity,
  upsertGitUserCredential
} from '../../src/db/queries/git-sources'
import {
  getGitConnectionById,
  upsertGitConnectionSharedCredential
} from '../../src/db/queries/git-connections'
import { revokeAllUserCredentials } from '../../src/db/queries/users'

/**
 * Stored credentials must never follow a target that moved. An upstream
 * whose origin / strategy / token endpoint changes, or a git repo someone
 * else repoints, would otherwise hand tokens issued for the OLD target to
 * the new one (2026-12 review, findings 1, 2, 5, 7 + the repo-delete bug).
 */

const BASE = 'https://ctxlayer-retarget.test'
const SESSION_SECRET = 'retarget-integration-secret'
const CSRF = 'csrf-retarget'
// 32 random bytes, base64 — fixed so sealing is deterministic in the test.
const KEY = 'JxQK0aw3pPRtKwhsoa3J9wQVcYAvkjbqcCpPjC4Sh7M='

const testEnv = {
  ...(env as unknown as Record<string, unknown>),
  PUBLIC_BASE_URL: BASE,
  SESSION_COOKIE_SECRET: SESSION_SECRET,
  ENCRYPTION_KEY: KEY
} as unknown as Env

const sealed = { ciphertext: new Uint8Array([1, 2, 3]), iv: new Uint8Array([4, 5, 6]), keyVersion: 1 }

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

async function seedUsers(): Promise<void> {
  await testEnv.DB.prepare(
    `INSERT INTO users (id, email, idp, idp_sub, role, created_at) VALUES
       ('rt-alice', 'alice@rt.test', 'github', 'rt-gh-alice', 'admin', 0),
       ('rt-bob',   'bob@rt.test',   'github', 'rt-gh-bob',   'admin', 0)`
  ).run()
}

async function cleanup(): Promise<void> {
  await testEnv.DB.batch([
    testEnv.DB.prepare(`DELETE FROM user_credentials`),
    testEnv.DB.prepare(`DELETE FROM upstream_shared_credentials`),
    testEnv.DB.prepare(`DELETE FROM upstream_servers`),
    testEnv.DB.prepare(`DELETE FROM git_sources`),
    testEnv.DB.prepare(`DELETE FROM git_connections`),
    testEnv.DB.prepare(`DELETE FROM audit_log WHERE actor_id LIKE 'rt-%'`),
    testEnv.DB.prepare(`DELETE FROM users WHERE id LIKE 'rt-%'`)
  ])
}

const count = async (sql: string, ...binds: unknown[]): Promise<number> =>
  (await testEnv.DB.prepare(sql).bind(...binds).first<{ n: number }>())?.n ?? 0

// ----- upstreams ----------------------------------------------------------

async function seedUpstream(strategy: string, authConfig: unknown = {}): Promise<void> {
  await testEnv.DB.batch([
    testEnv.DB.prepare(
      `INSERT INTO upstream_servers
         (id, slug, display_name, transport, url, auth_strategy, auth_config, created_at, updated_at)
       VALUES ('rt-up', 'up-rt', 'RT', 'streamable_http', 'https://old.rt.test/mcp', ?1, ?2, 0, 0)`
    ).bind(strategy, JSON.stringify(authConfig)),
    testEnv.DB.prepare(
      `INSERT INTO user_credentials
         (user_id, upstream_id, kind, ciphertext, iv, key_version, created_at, updated_at)
       VALUES ('rt-bob', 'rt-up', 'oauth', X'00', X'00', 1, 0, 0)`
    ),
    testEnv.DB.prepare(
      `INSERT INTO upstream_shared_credentials
         (upstream_id, kind, ciphertext, iv, key_version, created_at, updated_at)
       VALUES ('rt-up', 'bearer', X'00', X'00', 1, 0, 0)`
    )
  ])
}

const upstreamCreds = () =>
  count(
    `SELECT (SELECT COUNT(*) FROM user_credentials WHERE upstream_id = 'rt-up')
          + (SELECT COUNT(*) FROM upstream_shared_credentials WHERE upstream_id = 'rt-up') AS n`
  )

describe('upstream PATCH — credentials do not follow a moved target', () => {
  beforeEach(seedUsers)
  afterEach(cleanup)

  it('keeps credentials on an ordinary edit and on a same-origin path change', async () => {
    await seedUpstream('user_oauth')
    expect((await call('rt-alice', 'PATCH', '/api/admin/upstreams/rt-up', { displayName: 'New' })).status).toBe(204)
    expect(
      (await call('rt-alice', 'PATCH', '/api/admin/upstreams/rt-up', { url: 'https://old.rt.test/v2/mcp' })).status
    ).toBe(204)
    expect(await upstreamCreds()).toBe(2)
  })

  it('drops every stored credential when the URL moves to another origin', async () => {
    await seedUpstream('user_oauth', { oauth: { client_info: { client_id: 'dcr-1' } } })
    const res = await call('rt-alice', 'PATCH', '/api/admin/upstreams/rt-up', {
      url: 'https://elsewhere.rt.test/mcp'
    })
    expect(res.status).toBe(204)
    expect(await upstreamCreds()).toBe(0)
    // The DCR registration belonged to the old server too — a URL-only PATCH
    // carries no config, so it has to be dropped explicitly.
    const row = await testEnv.DB.prepare(`SELECT auth_config FROM upstream_servers WHERE id = 'rt-up'`).first<{
      auth_config: string
    }>()
    expect(JSON.parse(row?.auth_config ?? '{}').oauth?.client_info).toBeUndefined()
    const audit = await testEnv.DB.prepare(
      `SELECT meta AS meta_json FROM audit_log WHERE actor_id = 'rt-alice' AND action = 'upstream.update'`
    ).first<{ meta_json: string }>()
    expect(JSON.parse(audit?.meta_json ?? '{}').credentialsCleared).toBe(2)
  })

  it('drops them when the auth strategy changes', async () => {
    await seedUpstream('user_bearer')
    await call('rt-alice', 'PATCH', '/api/admin/upstreams/rt-up', { authStrategy: 'shared_bearer' })
    expect(await upstreamCreds()).toBe(0)
  })

  it('refuses to carry a sealed client secret to a token URL on another host', async () => {
    const oauth = {
      clientId: 'app-1',
      authorizeUrl: 'https://idp.rt.test/authorize',
      tokenUrl: 'https://idp.rt.test/token'
    }
    await seedUpstream('user_oauth', { oauth: { ...oauth, clientSecretCiphertext: 'v1:AAAA:BBBB' } })
    const moved = { oauth: { ...oauth, tokenUrl: 'https://attacker.rt.test/token' } }
    const res = await call('rt-alice', 'PATCH', '/api/admin/upstreams/rt-up', { authConfig: moved })
    expect(res.status).toBe(400)
    expect(((await res.json()) as { error: string }).error).toBe('client_secret_required')
    expect(await upstreamCreds()).toBe(2) // nothing changed

    // With the secret re-entered the move is allowed — and the users' tokens,
    // issued by the old token endpoint, are dropped.
    const ok = await call('rt-alice', 'PATCH', '/api/admin/upstreams/rt-up', {
      authConfig: { oauth: { ...moved.oauth, clientSecret: 'fresh-secret' } }
    })
    expect(ok.status).toBe(204)
    expect(await upstreamCreds()).toBe(0)
  })
})

// ----- git ----------------------------------------------------------------

async function seedRepo(slug: string, connectionId?: string) {
  return createGitSource(testEnv, {
    slug,
    displayName: slug,
    provider: 'github',
    owner: 'acme',
    repo: slug,
    branch: 'main',
    readStrategy: 'user_oauth',
    connectionId,
    createdBy: 'rt-alice'
  })
}

describe('git — repos, connections and credentials', () => {
  beforeEach(seedUsers)
  afterEach(cleanup)

  it('deleting one repo keeps its siblings, their connection and its credentials', async () => {
    const a = await seedRepo('repo-rt-a')
    const b = await seedRepo('repo-rt-b', a.connection_id)
    await upsertGitConnectionSharedCredential(testEnv, a.connection_id, { ...sealed, createdBy: 'rt-alice' })

    expect((await call('rt-alice', 'DELETE', `/api/admin/git-sources/${a.id}`)).status).toBe(204)
    expect(await getGitSourceById(testEnv, a.id)).toBeNull()
    expect(await getGitSourceById(testEnv, b.id)).not.toBeNull()
    expect(await getGitSharedCredential(testEnv, b.id)).not.toBeNull()

    // The last repo leaves the connection standing: it is deleted on its own.
    await call('rt-alice', 'DELETE', `/api/admin/git-sources/${b.id}`)
    expect(await getGitConnectionById(testEnv, a.connection_id)).not.toBeNull()
  })

  it('a repo attached to a connection inherits its credential strategies', async () => {
    const a = await seedRepo('repo-rt-a')
    const res = await call('rt-alice', 'POST', '/api/admin/git-sources', {
      slug: 'repo-rt-attached',
      displayName: 'Attached',
      provider: 'github',
      owner: 'acme',
      repo: 'attached',
      connectionId: a.connection_id
    })
    expect(res.status).toBe(201)
    const row = (await res.json()) as { id: string }
    expect((await getGitSourceById(testEnv, row.id))?.read_strategy).toBe('user_oauth')
  })

  it('clears another admin’s sync identity when the read target is repointed', async () => {
    const a = await seedRepo('repo-rt-a')
    await upsertGitUserCredential(testEnv, 'rt-bob', a.id, { ...sealed, kind: 'oauth' })
    await setGitSyncIdentity(testEnv, a.id, 'rt-bob')

    // Not a read-target change: stays.
    await call('rt-alice', 'PATCH', `/api/admin/git-sources/${a.id}`, { displayName: 'Renamed', repo: 'repo-rt-a' })
    expect((await getGitSourceById(testEnv, a.id))?.sync_as_user_id).toBe('rt-bob')

    // The designee repointing their own token: stays.
    await call('rt-bob', 'PATCH', `/api/admin/git-sources/${a.id}`, { pathPrefix: 'docs' })
    expect((await getGitSourceById(testEnv, a.id))?.sync_as_user_id).toBe('rt-bob')

    // Someone else aiming it at another repo: cleared, and audited.
    await call('rt-alice', 'PATCH', `/api/admin/git-sources/${a.id}`, { repo: 'private-payroll' })
    expect((await getGitSourceById(testEnv, a.id))?.sync_as_user_id).toBeNull()
    expect(
      await count(
        `SELECT COUNT(*) AS n FROM audit_log
          WHERE actor_id = 'rt-alice' AND action = 'git_source.sync_identity_clear'`
      )
    ).toBe(1)
  })

  it('ignores a base URL in a repo PATCH — the host belongs to the connection', async () => {
    const a = await seedRepo('repo-rt-a')
    await call('rt-alice', 'PATCH', `/api/admin/git-sources/${a.id}`, { baseUrl: 'https://evil.rt.test' })
    expect((await getGitSourceById(testEnv, a.id))?.base_url).toBeNull()
  })

  it('moving the OAuth token URL needs the secret again and drops users’ OAuth tokens', async () => {
    const a = await seedRepo('repo-rt-a')
    const cfg = {
      clientId: 'app-1',
      authorizeUrl: 'https://github.com/login/oauth/authorize',
      tokenUrl: 'https://github.com/login/oauth/access_token',
      scopes: ['repo'],
      clientSecret: 's3cret'
    }
    expect((await call('rt-alice', 'PUT', `/api/admin/git-connections/${a.connection_id}/oauth`, cfg)).status).toBe(204)
    await upsertGitUserCredential(testEnv, 'rt-bob', a.id, { ...sealed, kind: 'oauth' })
    await upsertGitUserCredential(testEnv, 'rt-alice', a.id, { ...sealed, kind: 'bearer' })
    await setGitSyncIdentity(testEnv, a.id, 'rt-bob')

    const { clientSecret: _omit, ...withoutSecret } = cfg
    const moved = { ...withoutSecret, tokenUrl: 'https://attacker.rt.test/token' }
    const refused = await call('rt-alice', 'PUT', `/api/admin/git-connections/${a.connection_id}/oauth`, moved)
    expect(refused.status).toBe(400)
    expect(await hasGitUserCredential(testEnv, 'rt-bob', a.id)).toBe(true)

    const ok = await call('rt-alice', 'PUT', `/api/admin/git-connections/${a.connection_id}/oauth`, {
      ...moved,
      clientSecret: 'new-secret'
    })
    expect(ok.status).toBe(204)
    expect(await hasGitUserCredential(testEnv, 'rt-bob', a.id)).toBe(false) // OAuth bundle gone
    expect(await hasGitUserCredential(testEnv, 'rt-alice', a.id)).toBe(true) // PAT untouched
    expect((await getGitSourceById(testEnv, a.id))?.sync_as_user_id).toBeNull()
  })

  it('rejects an OAuth authorize URL that points back at this deployment', async () => {
    const a = await seedRepo('repo-rt-a')
    const res = await call('rt-alice', 'PUT', `/api/admin/git-connections/${a.connection_id}/oauth`, {
      clientId: 'app-1',
      authorizeUrl: `${BASE}/oauth/authorize`,
      tokenUrl: 'https://github.com/login/oauth/access_token'
    })
    expect(res.status).toBe(400)
  })

  it('revoking all of a user’s credentials covers git tokens and their sync identity', async () => {
    const a = await seedRepo('repo-rt-a')
    await upsertGitUserCredential(testEnv, 'rt-bob', a.id, { ...sealed, kind: 'oauth' })
    await setGitSyncIdentity(testEnv, a.id, 'rt-bob')
    expect(await revokeAllUserCredentials(testEnv, 'rt-bob')).toBe(1)
    expect(await hasGitUserCredential(testEnv, 'rt-bob', a.id)).toBe(false)
    expect((await getGitSourceById(testEnv, a.id))?.sync_as_user_id).toBeNull()
  })

  it('a user disconnecting stops the scheduled sync that ran as them', async () => {
    const a = await seedRepo('repo-rt-a')
    await testEnv.DB.prepare(
      `INSERT INTO git_connection_visibility (connection_id, scope_kind, scope_id) VALUES (?1, 'everyone', '')`
    )
      .bind(a.connection_id)
      .run()
    await upsertGitUserCredential(testEnv, 'rt-bob', a.id, { ...sealed, kind: 'bearer' })
    await setGitSyncIdentity(testEnv, a.id, 'rt-bob')
    expect((await call('rt-bob', 'DELETE', `/api/git-sources/${a.id}/credentials`)).status).toBe(204)
    expect((await getGitSourceById(testEnv, a.id))?.sync_as_user_id).toBeNull()
  })

  it('hands the git refresh lease to exactly one caller until it expires', async () => {
    const a = await seedRepo('repo-rt-a')
    expect(await acquireGitRefreshLease(testEnv, 'rt-bob', a.id, 60)).toBe(false) // no row yet
    await upsertGitUserCredential(testEnv, 'rt-bob', a.id, { ...sealed, kind: 'oauth' })
    expect(await acquireGitRefreshLease(testEnv, 'rt-bob', a.id, 60)).toBe(true)
    expect(await acquireGitRefreshLease(testEnv, 'rt-bob', a.id, 60)).toBe(false)
    await testEnv.DB.prepare(`UPDATE git_user_credentials SET refresh_lock_until = 1`).run()
    expect(await acquireGitRefreshLease(testEnv, 'rt-bob', a.id, 60)).toBe(true)
  })
})
