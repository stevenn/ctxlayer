import { createExecutionContext, env } from 'cloudflare:test'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  AdminGitConnectionRow,
  GitAddReposResponse,
  GitDiscoverResponse
} from '@ctxlayer/shared'
import { app } from '../../src/app'
import { signSession } from '../../src/auth/session'
import type { Env } from '../../src/env'
import { createGitSource, getGitSourceById } from '../../src/db/queries/git-sources'
import { runScheduledDiscovery } from '../../src/git/discovery'

/**
 * Repo discovery on a connection: list what its token can reach, add picked
 * repositories, and the hourly check that notices new ones — which only
 * suggests, only with the shared token, and only inside one named account.
 */

const queued: string[] = []
const BASE = 'https://ctxlayer-gitdisc.test'
const SESSION_SECRET = 'gitdisc-integration-secret'
const CSRF = 'csrf-gitdisc'
const KEY = 'JxQK0aw3pPRtKwhsoa3J9wQVcYAvkjbqcCpPjC4Sh7M='
const TOKEN = 'ghp_sharedtokenvalue0123456789'

const testEnv = {
  ...(env as unknown as Record<string, unknown>),
  PUBLIC_BASE_URL: BASE,
  SESSION_COOKIE_SECRET: SESSION_SECRET,
  ENCRYPTION_KEY: KEY,
  GIT_SYNC_QUEUE: { send: async (m: { sourceId: string }) => void queued.push(m.sourceId) }
} as unknown as Env

/** What the provider's org listing returns right now. */
let orgRepos: string[] = []
let providerStatus = 200
const authSeen: string[] = []

async function call(method: string, path: string, body?: unknown): Promise<Response> {
  const cookie = await signSession({ userId: 'gd-alice', role: 'admin', epoch: 0 }, SESSION_SECRET)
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

async function seedConnection(): Promise<string> {
  const repo = await createGitSource(testEnv, {
    slug: 'repo-gd-handbook',
    displayName: 'handbook',
    provider: 'github',
    owner: 'acme',
    repo: 'handbook',
    createdBy: 'gd-alice'
  })
  const res = await call('PUT', `/api/admin/git-connections/${repo.connection_id}/shared-credentials`, {
    token: TOKEN
  })
  expect(res.status).toBe(204)
  queued.length = 0
  return repo.connection_id
}

const connection = async (id: string) =>
  (await (await call('GET', `/api/admin/git-connections/${id}`)).json()) as AdminGitConnectionRow

describe('git repo discovery', () => {
  beforeEach(async () => {
    orgRepos = ['handbook', 'runbooks']
    providerStatus = 200
    authSeen.length = 0
    await testEnv.DB.prepare(
      `INSERT INTO users (id, email, idp, idp_sub, role, created_at)
       VALUES ('gd-alice', 'gd-alice@gd.test', 'github', 'gd-alice', 'admin', 0)`
    ).run()
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL, init?: RequestInit) => {
        const url = new URL(String(input))
        authSeen.push(new Headers(init?.headers).get('authorization') ?? '')
        const json = (body: unknown, status = 200) =>
          new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
        if (providerStatus !== 200) return json({ message: `bad token ${TOKEN}` }, providerStatus)
        if (url.pathname === '/user') return json({ login: 'docs-bot' })
        if (url.pathname === '/orgs/acme/repos') {
          return json(
            orgRepos.map((name) => ({
              name,
              owner: { login: 'acme' },
              default_branch: 'main',
              private: true,
              archived: false
            }))
          )
        }
        return json({ message: 'not found' }, 404)
      })
    )
  })
  afterEach(async () => {
    vi.unstubAllGlobals()
    await testEnv.DB.batch([
      testEnv.DB.prepare(`DELETE FROM git_connections`),
      testEnv.DB.prepare(`DELETE FROM git_sources`),
      testEnv.DB.prepare(`DELETE FROM audit_log WHERE actor_id = 'gd-alice'`),
      testEnv.DB.prepare(`DELETE FROM users WHERE id LIKE 'gd-%'`)
    ])
  })

  it('lists what the shared token can reach and marks what is already mirrored', async () => {
    const id = await seedConnection()
    await call('PATCH', `/api/admin/git-connections/${id}`, { orgScope: 'acme' })
    const res = await call('POST', `/api/admin/git-connections/${id}/discover`)
    expect(res.status).toBe(200)
    const out = (await res.json()) as GitDiscoverResponse
    expect(out).toMatchObject({ ok: true, via: 'shared', account: 'docs-bot', complete: true })
    if (!out.ok) throw new Error('unreachable')
    expect(out.repos.map((r) => [r.repo, r.added])).toEqual([
      ['handbook', true],
      ['runbooks', false]
    ])
    expect(authSeen.every((a) => a === `Bearer ${TOKEN}`)).toBe(true)
  })

  it('a connection with no repositories yet lists with its shared token', async () => {
    const made = (await (
      await call('POST', '/api/admin/git-connections', {
        displayName: 'Acme',
        provider: 'github',
        orgScope: 'acme'
      })
    ).json()) as AdminGitConnectionRow
    const path = `/api/admin/git-connections/${made.id}`
    // No token yet: nothing to list with, and the provider is not called.
    expect(await (await call('POST', `${path}/discover`)).json()).toEqual({
      ok: false,
      reason: 'no_credential'
    })
    expect(authSeen).toEqual([])

    expect((await call('PUT', `${path}/shared-credentials`, { token: TOKEN })).status).toBe(204)
    const out = (await (await call('POST', `${path}/discover`)).json()) as GitDiscoverResponse
    if (!out.ok) throw new Error(`expected a listing, got ${out.reason}`)
    expect(out.via).toBe('shared')
    expect(out.repos.map((r) => [r.repo, r.added])).toEqual([
      ['handbook', false],
      ['runbooks', false]
    ])
    expect(authSeen.every((a) => a === `Bearer ${TOKEN}`)).toBe(true)
  })

  it('a personal-sign-in connection with no repositories has nothing to list with', async () => {
    const made = (await (
      await call('POST', '/api/admin/git-connections', {
        displayName: 'Personal',
        provider: 'github',
        readStrategy: 'user_oauth'
      })
    ).json()) as AdminGitConnectionRow
    const out = await (await call('POST', `/api/admin/git-connections/${made.id}/discover`)).json()
    expect(out).toEqual({ ok: false, reason: 'no_credential' })
    expect(authSeen).toEqual([])
  })

  it('reports a refused token as a code, without the provider’s words', async () => {
    const id = await seedConnection()
    providerStatus = 401
    const res = await call('POST', `/api/admin/git-connections/${id}/discover`)
    const text = await res.text()
    expect(JSON.parse(text)).toEqual({ ok: false, reason: 'auth_failed' })
    expect(text).not.toContain(TOKEN)
  })

  it('says so when there is no credential to list with', async () => {
    const id = await seedConnection()
    await call('DELETE', `/api/admin/git-connections/${id}/shared-credentials`)
    const out = await (await call('POST', `/api/admin/git-connections/${id}/discover`)).json()
    expect(out).toEqual({ ok: false, reason: 'no_credential' })
    expect(authSeen).toEqual([])
  })

  it('adds picked repositories on the connection and starts their first sync', async () => {
    const id = await seedConnection()
    const res = await call('POST', `/api/admin/git-connections/${id}/repos`, {
      repos: [
        { owner: 'acme', repo: 'runbooks' },
        { owner: 'ACME', repo: 'Handbook' },
        { owner: 'acme', repo: 'handbook-2' },
        { owner: '', repo: 'ownerless' }
      ]
    })
    expect(res.status).toBe(201)
    const out = (await res.json()) as GitAddReposResponse
    expect(out.added.map((a) => a.slug)).toEqual(['repo-runbooks', 'repo-handbook-2'])
    // Already mirrored (whatever the case), or not addressable: left alone.
    expect(out.skipped.map((s) => s.repo)).toEqual(['Handbook', 'ownerless'])
    const added = await getGitSourceById(testEnv, out.added[0]?.id ?? '')
    expect(added).toMatchObject({
      connection_id: id,
      owner: 'acme',
      repo: 'runbooks',
      branch: '',
      read_strategy: 'shared_bearer',
      enabled: 1,
      // Nobody's personal token comes along with a new repository.
      sync_as_user_id: null
    })
    await new Promise((r) => setTimeout(r, 0))
    expect(queued).toEqual(out.added.map((a) => a.id))
  })

  it('finds another slug when the obvious one is taken', async () => {
    const id = await seedConnection()
    await createGitSource(testEnv, {
      slug: 'repo-runbooks',
      displayName: 'runbooks',
      provider: 'github',
      owner: 'other',
      repo: 'runbooks',
      createdBy: 'gd-alice'
    })
    const res = await call('POST', `/api/admin/git-connections/${id}/repos`, {
      repos: [{ owner: 'acme', repo: 'runbooks' }]
    })
    const out = (await res.json()) as GitAddReposResponse
    expect(out.added.map((a) => a.slug)).toEqual(['repo-runbooks-2'])
  })

  it('the hourly check needs the shared token and a named account', async () => {
    const id = await seedConnection()
    const noScope = await call('PATCH', `/api/admin/git-connections/${id}`, { discoverNewRepos: true })
    expect(noScope.status).toBe(400)
    expect(await noScope.json()).toEqual({ error: 'scope_required' })
    const personal = await call('PATCH', `/api/admin/git-connections/${id}`, {
      discoverNewRepos: true,
      orgScope: 'acme',
      readStrategy: 'user_oauth'
    })
    expect(await personal.json()).toEqual({ error: 'shared_token_required' })

    const ok = await call('PATCH', `/api/admin/git-connections/${id}`, {
      discoverNewRepos: true,
      orgScope: '/acme/'
    })
    expect(ok.status).toBe(204)
    expect((await connection(id)).discovery).toMatchObject({ enabled: true, orgScope: 'acme' })

    // Reading with personal credentials takes the check's footing away.
    await call('PATCH', `/api/admin/git-connections/${id}`, { readStrategy: 'user_bearer' })
    expect((await connection(id)).discovery.enabled).toBe(false)
  })

  it('offers only repositories that appear after the first run, and never adds them itself', async () => {
    const id = await seedConnection()
    await call('PATCH', `/api/admin/git-connections/${id}`, { discoverNewRepos: true, orgScope: 'acme' })

    // First run: what exists is the baseline, not news.
    expect(await runScheduledDiscovery(testEnv)).toEqual({ connections: 1, failed: 0, newRepos: 0 })
    expect((await connection(id)).discovery.newRepos).toEqual([])

    orgRepos = ['handbook', 'runbooks', 'adr']
    expect(await runScheduledDiscovery(testEnv)).toMatchObject({ failed: 0, newRepos: 1 })
    const after = await connection(id)
    expect(after.discovery.newRepos.map((r) => r.repo)).toEqual(['adr'])
    expect(after.discovery.lastRunAt).not.toBeNull()
    // Suggested, not mirrored.
    expect(after.repos.map((r) => r.repo)).toEqual(['handbook'])
    expect(queued).toEqual([])

    // Dismissed: stays known, stops being offered.
    const ack = await call('POST', `/api/admin/git-connections/${id}/discovered/acknowledge`, {
      repos: [{ owner: 'acme', project: '', repo: 'adr' }]
    })
    expect(ack.status).toBe(204)
    expect((await connection(id)).discovery.newRepos).toEqual([])
    expect(await runScheduledDiscovery(testEnv)).toMatchObject({ newRepos: 0 })
  })

  it('an added repository is no longer offered as new', async () => {
    const id = await seedConnection()
    await call('PATCH', `/api/admin/git-connections/${id}`, { discoverNewRepos: true, orgScope: 'acme' })
    await runScheduledDiscovery(testEnv)
    orgRepos = ['handbook', 'runbooks', 'adr']
    await runScheduledDiscovery(testEnv)
    await call('POST', `/api/admin/git-connections/${id}/repos`, { repos: [{ owner: 'acme', repo: 'adr' }] })
    expect((await connection(id)).discovery.newRepos).toEqual([])
  })

  it('records why a scheduled run failed and leaves other connections alone', async () => {
    const id = await seedConnection()
    await call('PATCH', `/api/admin/git-connections/${id}`, { discoverNewRepos: true, orgScope: 'acme' })
    providerStatus = 403
    expect(await runScheduledDiscovery(testEnv)).toEqual({ connections: 1, failed: 1, newRepos: 0 })
    expect((await connection(id)).discovery.lastError).toBe('forbidden')
    providerStatus = 200
    await runScheduledDiscovery(testEnv)
    expect((await connection(id)).discovery.lastError).toBeNull()
  })

  it('skips connections that did not opt in', async () => {
    await seedConnection()
    expect(await runScheduledDiscovery(testEnv)).toEqual({ connections: 0, failed: 0, newRepos: 0 })
    expect(authSeen).toEqual([])
  })

  it('takes a fresh baseline when the account changes', async () => {
    const id = await seedConnection()
    await call('PATCH', `/api/admin/git-connections/${id}`, { discoverNewRepos: true, orgScope: 'acme' })
    await runScheduledDiscovery(testEnv)
    await call('PATCH', `/api/admin/git-connections/${id}`, { orgScope: 'other' })
    const row = await connection(id)
    expect(row.discovery).toMatchObject({ orgScope: 'other', enabled: true, lastRunAt: null })
  })
})
