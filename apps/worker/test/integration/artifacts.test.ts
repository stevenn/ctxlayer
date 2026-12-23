import { createExecutionContext, env } from 'cloudflare:test'
import type { ArtifactDetail, ArtifactSummary } from '@ctxlayer/shared'
import { beforeEach, describe, expect, it } from 'vitest'
import { app } from '../../src/app'
import { publishNewArtifact } from '../../src/artifacts/publish'
import { storeArtifactRevision } from '../../src/artifacts/store-revision'
import { signSession } from '../../src/auth/session'
import { deleteUser } from '../../src/db/queries/users'
import type { Env } from '../../src/env'

/** Artifacts end to end on real D1 + R2: REST gates, versions, signed pages. */

const APP = 'https://ctxlayer-artifacts.test'
const ART = 'https://pages.ctxlayer-artifacts.test'
const SECRET = 'artifacts-integration-secret'
const CSRF = 'csrf-artifacts'

const onEnv = {
  ...(env as unknown as Record<string, unknown>),
  PUBLIC_BASE_URL: APP,
  ARTIFACT_PUBLIC_URL: ART,
  SESSION_COOKIE_SECRET: SECRET
} as unknown as Env

type Who = 'ar-alice' | 'ar-bob' | 'ar-admin'

async function call(as: Who, method: string, path: string, body?: BodyInit, e: Env = onEnv) {
  const role = as === 'ar-admin' ? 'admin' : 'user'
  const cookie = await signSession({ userId: as, role, epoch: 0 }, SECRET)
  const headers: Record<string, string> = {
    cookie: `__Host-ctx_session=${cookie}; __Host-ctx_csrf=${CSRF}`,
    origin: APP,
    'x-csrf': CSRF
  }
  if (typeof body === 'string') headers['content-type'] = 'application/json'
  return app.request(
    `${APP}/api/artifacts${path}`,
    { method, headers, body },
    e,
    createExecutionContext()
  )
}

const PAGE = '<title>Report</title><script>document.body.append("v1")</script>'

const page = (html: string) => new TextEncoder().encode(html)
const DETAILS = { title: 'Report', description: 'Q4 numbers' }
const create = () => publishNewArtifact(onEnv, 'ar-alice', DETAILS, page(PAGE))

const detail = async (as: Who, id: string) =>
  (await (await call(as, 'GET', `/${id}`)).json()) as ArtifactDetail
const listed = async (as: Who) =>
  ((await (await call(as, 'GET', '')).json()) as ArtifactSummary[]).map((a) => a.id)
const patch = (as: Who, id: string, body: unknown) =>
  call(as, 'PATCH', `/${id}`, JSON.stringify(body))
const addVersion = (id: string, html: string) =>
  storeArtifactRevision(onEnv, { artifactId: id, authorId: 'ar-alice', bytes: page(html) })

async function viewUrl(as: Who, id: string, rev?: string): Promise<string> {
  const res = await call(as, 'GET', `/${id}/view-url${rev ? `?rev=${rev}` : ''}`)
  expect(res.status).toBe(200)
  return ((await res.json()) as { url: string }).url
}
const open = (url: string, e: Env = onEnv) => app.request(url, {}, e, createExecutionContext())

beforeEach(async () => {
  await onEnv.DB.batch([
    onEnv.DB.prepare('DELETE FROM artifacts'),
    onEnv.DB.prepare(`DELETE FROM audit_log WHERE action LIKE 'artifact.%'`),
    onEnv.DB.prepare('DELETE FROM users'),
    onEnv.DB.prepare(
      `INSERT INTO users (id, email, idp, idp_sub, role, created_at) VALUES
         ('ar-alice', 'alice@ar.test', 'github', 'ar-gh-alice', 'user', 0),
         ('ar-bob',   'bob@ar.test',   'github', 'ar-gh-bob',   'user', 0),
         ('ar-admin', 'admin@ar.test', 'github', 'ar-gh-admin', 'admin', 0)`
    )
  ])
})

describe('create', () => {
  it('stores a private artifact with its tags', async () => {
    const tags = { teams: [], products: ['p1'], tags: ['Cost Review'] }
    const id = await publishNewArtifact(onEnv, 'ar-alice', { ...DETAILS, tags }, page(PAGE))
    expect(await detail('ar-alice', id)).toMatchObject({
      slug: 'art-report',
      visibility: 'private',
      canWrite: true,
      byteSize: PAGE.length,
      tags
    })
  })

  it('gives a second artifact with the same title its own slug', async () => {
    const [a, b] = [await create(), await create()]
    expect((await detail('ar-alice', a)).slug).not.toBe((await detail('ar-alice', b)).slug)
  })

  it('leaves nothing behind when the R2 write fails', async () => {
    const broken = {
      ...onEnv,
      DOCS_BUCKET: { put: () => Promise.reject(new Error('r2 down')) }
    } as unknown as Env
    await expect(publishNewArtifact(broken, 'ar-alice', DETAILS, page(PAGE))).rejects.toThrow(
      'r2 down'
    )
    for (const table of ['artifacts', 'artifact_revisions']) {
      const n = await onEnv.DB.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first<{ n: number }>()
      expect(n?.n, table).toBe(0)
    }
  })

  it('is not possible through the app, nor is changing the details', async () => {
    const id = await create()
    const before = await detail('ar-alice', id)
    const html = () => new Blob([PAGE], { type: 'text/html' })
    expect((await call('ar-alice', 'POST', '', html())).status).toBe(404)
    expect((await call('ar-alice', 'POST', `/${id}/versions`, html())).status).toBe(404)
    expect((await patch('ar-alice', id, { title: 'New' })).status).toBe(400)
    await patch('ar-alice', id, { visibility: 'private', title: 'New', tags: { tags: ['x'] } })
    expect(await detail('ar-alice', id)).toEqual(before)
  })
})

describe('access', () => {
  it('makes a private artifact look nonexistent to others, an admin included', async () => {
    const id = await create()
    const missing = await call('ar-bob', 'GET', '/nope')
    const missingBody = await missing.text()
    for (const [method, path, body] of [
      ['GET', `/${id}`],
      ['GET', `/${id}/view-url`],
      ['GET', `/${id}/versions`],
      ['PATCH', `/${id}`, '{}'],
      ['DELETE', `/${id}`],
      ['POST', `/${id}/revert`, '{}']
    ] as const) {
      for (const who of ['ar-bob', 'ar-admin'] as const) {
        const res = await call(who, method, path, body)
        expect([res.status, await res.text()], `${who} ${method} ${path}`).toEqual([
          404,
          missingBody
        ])
      }
    }
    expect(await listed('ar-bob')).toEqual([])
    expect(await listed('ar-alice')).toEqual([id])
    expect(await listed('ar-admin')).toEqual([])
  })

  it('lets a reader of a shared artifact open it and nothing else', async () => {
    const id = await create()
    expect((await patch('ar-alice', id, { visibility: 'org' })).status).toBe(204)
    expect(await listed('ar-bob')).toEqual([id])
    expect((await detail('ar-bob', id)).canWrite).toBe(false)
    expect((await open(await viewUrl('ar-bob', id))).status).toBe(200)
    for (const [method, path, body] of [
      ['PATCH', `/${id}`, '{"visibility":"private"}'],
      ['DELETE', `/${id}`],
      ['GET', `/${id}/versions`],
      ['POST', `/${id}/revert`, '{}']
    ] as const) {
      expect((await call('ar-bob', method, path, body)).status, `${method} ${path}`).toBe(403)
    }
    await patch('ar-alice', id, { visibility: 'private' })
    expect((await call('ar-bob', 'GET', `/${id}`)).status).toBe(404)
  })

  it('audits sharing and unsharing under their own names, once per change', async () => {
    const id = await create()
    await patch('ar-alice', id, { visibility: 'org' })
    await patch('ar-alice', id, { visibility: 'org' })
    await patch('ar-alice', id, { visibility: 'private' })
    const { results } = await onEnv.DB.prepare(
      `SELECT action, actor_id FROM audit_log WHERE target = ?1 AND action LIKE 'artifact.%share'`
    )
      .bind(id)
      .all<{ action: string; actor_id: string }>()
    expect(results).toHaveLength(2)
    expect(results).toContainEqual({ action: 'artifact.share', actor_id: 'ar-alice' })
    expect(results).toContainEqual({ action: 'artifact.unshare', actor_id: 'ar-alice' })
  })

  it("keeps a deleted user's artifact, without an author", async () => {
    const id = await create()
    await patch('ar-alice', id, { visibility: 'org' })
    await deleteUser(onEnv, 'ar-alice', 'ar-admin')
    expect(await detail('ar-admin', id)).toMatchObject({ createdBy: null })
  })

  it('is off without an artifact host', async () => {
    const off = { ...onEnv, ARTIFACT_PUBLIC_URL: '' } as Env
    expect((await call('ar-alice', 'GET', '', undefined, off)).status).toBe(404)
  })
})

describe('versions', () => {
  it('serves the newest version and reverts by moving the pointer', async () => {
    const id = await create()
    const v1 = (await detail('ar-alice', id)).currentRevId
    const v2 = await addVersion(id, '<!doctype html><p>v2')
    expect((await detail('ar-alice', id)).currentRevId).toBe(v2)
    expect(await (await open(await viewUrl('ar-alice', id))).text()).toContain('<!doctype html><p>v2')

    const versions = (await (await call('ar-alice', 'GET', `/${id}/versions`)).json()) as {
      id: string
    }[]
    expect(versions.map((v) => v.id)).toEqual([v2, v1])

    const res = await call('ar-alice', 'POST', `/${id}/revert`, JSON.stringify({ revisionId: v1 }))
    expect(res.status).toBe(200)
    expect(await (await open(await viewUrl('ar-alice', id))).text()).toContain('v1')
  })

  it('shows earlier versions to the author, not to other readers', async () => {
    const id = await create()
    const v1 = (await detail('ar-alice', id)).currentRevId
    const v2 = await addVersion(id, '<p>v2')
    await patch('ar-alice', id, { visibility: 'org' })
    expect((await open(await viewUrl('ar-alice', id, v1))).status).toBe(200)
    expect((await call('ar-bob', 'GET', `/${id}/view-url?rev=${v1}`)).status).toBe(404)
    expect((await call('ar-bob', 'GET', `/${id}/view-url?rev=${v2}`)).status).toBe(200)
  })

  it("does not mix up another artifact's version", async () => {
    const [a, b] = [await create(), await create()]
    const other = (await detail('ar-alice', b)).currentRevId
    expect((await call('ar-alice', 'GET', `/${a}/view-url?rev=${other}`)).status).toBe(404)
    const res = await call(
      'ar-alice',
      'POST',
      `/${a}/revert`,
      JSON.stringify({ revisionId: other })
    )
    expect(res.status).toBe(404)
  })
})

describe('the page', () => {
  it('is served on the artifact host, sandboxed, and nowhere else', async () => {
    const url = await viewUrl('ar-alice', await create())
    expect(url.startsWith(`${ART}/_artifact/view/`)).toBe(true)
    const res = await open(url)
    expect(res.status).toBe(200)
    expect(res.headers.get('content-security-policy')).toMatch(/^sandbox /)
    expect(res.headers.get('cache-control')).toBe('private, no-store')
    expect(res.headers.get('set-cookie')).toBeNull()
    // With our script after it. The stored file does not have that.
    const served = await res.text()
    expect(served).toContain(PAGE)
    expect(served).toContain('ctxlayer:connect')

    expect((await open(url.replace(ART, APP))).status).toBe(404)
  })

  it('stops opening once the artifact is deleted, even with a fresh token', async () => {
    const id = await create()
    const url = await viewUrl('ar-alice', id)
    expect((await call('ar-alice', 'DELETE', `/${id}`)).status).toBe(204)
    expect((await open(url)).status).toBe(404)
    expect((await call('ar-alice', 'GET', `/${id}`)).status).toBe(404)
    expect(await listed('ar-admin')).toEqual([])
  })

  it('refuses a bad token with the same policy headers', async () => {
    const res = await open(`${ART}/_artifact/view/abc.def`)
    expect(res.status).toBe(403)
    expect(res.headers.get('content-security-policy')).toMatch(/^sandbox /)
  })
})
