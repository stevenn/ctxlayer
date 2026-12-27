import { createExecutionContext, env } from 'cloudflare:test'
import type { AdminArtifact, ArtifactDetail, ArtifactPublicLink } from '@ctxlayer/shared'
import { beforeEach, describe, expect, it } from 'vitest'
import { app } from '../../src/app'
import { publishNewArtifact } from '../../src/artifacts/publish'
import { storeArtifactRevision } from '../../src/artifacts/store-revision'
import { signSession } from '../../src/auth/session'
import { deleteUser, setUserStatus } from '../../src/db/queries/users'
import type { Env, McpProps } from '../../src/env'
import { SHARED_BUILTINS } from '../../src/mcp/builtins'

/** Public links (docs/plan/P-artifacts.md): who makes one, what it shows, when it ends. */

const APP = 'https://ctx.public.test'
const ART = 'https://pages.public.test'
const SECRET = 'public-integration-secret'
const CSRF = 'csrf-public'
const on = {
  ...(env as unknown as Record<string, unknown>),
  PUBLIC_BASE_URL: APP,
  ARTIFACT_PUBLIC_URL: ART,
  ARTIFACT_PUBLIC_LINKS: 'on',
  SESSION_COOKIE_SECRET: SECRET,
  DOC_REINDEX_QUEUE: { send: async () => {} }
} as unknown as Env
const off = { ...on, ARTIFACT_PUBLIC_LINKS: '' } as Env

type Who = 'alice' | 'bob' | 'admin'
const uid = (who: Who) => `pu-${who}`

async function api(as: Who, method: string, path: string, body?: unknown, e = on, csrf = CSRF) {
  const role = as === 'admin' ? 'admin' : 'user'
  const cookie = await signSession({ userId: uid(as), role, epoch: 0 }, SECRET)
  return app.request(
    `${APP}/api${path}`,
    {
      method,
      headers: {
        cookie: `__Host-ctx_session=${cookie}; __Host-ctx_csrf=${CSRF}`,
        origin: APP,
        'x-csrf': csrf,
        'content-type': 'application/json'
      },
      body: body === undefined ? undefined : JSON.stringify(body)
    },
    e,
    createExecutionContext()
  )
}

const bytes = (html: string) => new TextEncoder().encode(html)
const create = () =>
  publishNewArtifact(on, uid('alice'), { title: 'Plan <b>', description: 'd' }, bytes('<p>first'))
const addVersion = (id: string, html: string) =>
  storeArtifactRevision(on, { artifactId: id, authorId: uid('alice'), bytes: bytes(html) })
const detail = async (as: Who, id: string, e = on) =>
  (await (await api(as, 'GET', `/artifacts/${id}`, undefined, e)).json()) as ArtifactDetail
const put = (as: Who, id: string, revisionId: string, e = on) =>
  api(as, 'PUT', `/artifacts/${id}/public-link`, { revisionId }, e)
const remove = (as: Who, id: string) => api(as, 'DELETE', `/artifacts/${id}/public-link`)

async function makePublic(id: string): Promise<ArtifactPublicLink> {
  const res = await put('alice', id, (await detail('alice', id)).currentRevId)
  expect(res.status).toBe(200)
  return (await res.json()) as ArtifactPublicLink
}
/** As a visitor: no cookie, no header of ours. */
const visit = (url: string, e = on, headers: Record<string, string> = {}) =>
  app.request(url, { headers }, e, createExecutionContext())
const statuses = async (url: string, e = on) => [
  (await visit(url, e)).status,
  (await visit(`${url}/page`, e)).status
]
const audited = async (id: string) =>
  (
    await on.DB.prepare(
      `SELECT action FROM audit_log WHERE target = ?1 AND action LIKE 'artifact.public%' ORDER BY rowid`
    )
      .bind(id)
      .all<{ action: string }>()
  ).results.map((r) => r.action.replace('artifact.public_link_', ''))

beforeEach(async () => {
  await on.DB.batch([
    on.DB.prepare('DELETE FROM artifacts'),
    on.DB.prepare('DELETE FROM audit_log'),
    on.DB.prepare('DELETE FROM users'),
    on.DB.prepare(
      `INSERT INTO users (id, email, name, idp, idp_sub, role, created_at) VALUES
         ('pu-alice', 'alice@pu.test', 'Alice', 'github', 'pu1', 'user', 0),
         ('pu-bob',   'bob@pu.test',   'Bob',   'github', 'pu2', 'user', 0),
         ('pu-admin', 'admin@pu.test', 'Admin', 'github', 'pu3', 'admin', 0)`
    )
  ])
})

describe('a public page', () => {
  it('opens for anyone, inside our own frame', async () => {
    const id = await create()
    const { url } = await makePublic(id)
    expect(url.startsWith(`${ART}/_artifact/public/`)).toBe(true)
    expect(url).not.toContain(id)

    const outer = await visit(url)
    expect(outer.status).toBe(200)
    const csp = outer.headers.get('content-security-policy')
    expect(csp).toContain(`frame-src ${ART}`)
    expect(csp).toContain("default-src 'none'")
    expect(csp).not.toContain('script-src')
    expect(outer.headers.get('x-robots-tag')).toContain('noindex')
    const frame = await outer.text()
    // Visitors see the page and nothing of ours.
    expect(frame).not.toMatch(/ctxlayer|<header/i)
    expect(frame).toContain('Plan &lt;b&gt;')
    expect(frame).not.toContain('<b>')
    // Nothing about the organization's side of it.
    for (const secret of [id, 'alice', 'Alice', APP]) expect(frame).not.toContain(secret)

    const inner = await visit(`${url}/page`)
    expect(inner.status).toBe(200)
    expect(inner.headers.get('content-security-policy')).toMatch(/^sandbox /)
    expect(inner.headers.get('content-security-policy')).not.toContain('allow-same-origin')
    expect(inner.headers.get('content-security-policy')).toContain(`frame-ancestors ${ART}`)
    expect(inner.headers.get('x-robots-tag')).toContain('noindex')
    const page = await inner.text()
    expect(page).toContain('<p>first')
    expect(page).toContain('"standalone":true')
  })

  it('is not served without that frame, nor on the app host', async () => {
    const { url } = await makePublic(await create())
    const alone = await visit(`${url}/page`, on, { 'sec-fetch-dest': 'document' })
    expect(alone.status).toBe(302)
    expect(alone.headers.get('location')).toBe(new URL(url).pathname)
    expect((await visit(`${url}/page`, on, { 'sec-fetch-dest': 'iframe' })).status).toBe(200)
    expect(await statuses(url.replace(ART, APP))).toEqual([404, 404])
  })

  it('keeps its version and title until the owner moves it', async () => {
    const id = await create()
    const link = await makePublic(id)
    const text = async () => (await visit(`${link.url}/page`)).text()

    const v2 = await addVersion(id, '<p>second')
    await on.DB.prepare(`UPDATE artifacts SET title = 'Secret name' WHERE id = ?1`).bind(id).run()
    expect(await text()).toContain('<p>first')
    expect(await (await visit(link.url)).text()).not.toContain('Secret name')
    expect((await detail('alice', id)).publicAccess?.link).toEqual(link)

    const moved = (await (await put('alice', id, v2)).json()) as ArtifactPublicLink
    expect(moved).toMatchObject({ url: link.url, revisionId: v2, title: 'Secret name' })
    expect(await text()).toContain('<p>second')
    expect(await audited(id)).toEqual(['create', 'update'])
  })

  it('can be put on a home screen under its own name', async () => {
    const { url } = await makePublic(await create())
    const path = new URL(url).pathname
    const frame = await (await visit(url)).text()
    expect(frame).toContain('name="apple-mobile-web-app-capable" content="yes"')
    expect(frame).toContain('name="apple-mobile-web-app-title" content="Plan &lt;b&gt;"')
    // Without this fixed strip iOS blurs the top of the page.
    expect(frame).toContain('<div class="top-edge"')
    expect(frame).toContain(`rel="manifest" href="${path}/manifest.webmanifest"`)

    const res = await visit(`${url}/manifest.webmanifest`)
    expect(res.headers.get('content-type')).toBe('application/manifest+json')
    const manifest = (await res.json()) as { icons: { src: string }[] }
    expect(manifest).toMatchObject({ name: 'Plan <b>', start_url: path, display: 'standalone' })
    expect(JSON.stringify(manifest)).not.toMatch(/ctxlayer|alice/i)

    const icon = await visit(`${ART}${manifest.icons[0]?.src}`)
    expect(icon.headers.get('content-type')).toBe('image/png')
    expect([...new Uint8Array(await icon.arrayBuffer()).slice(1, 4)]).toEqual([80, 78, 71])
    expect((await visit(`${ART}${manifest.icons[0]?.src}`, off)).status).toBe(404)

    await on.DB.prepare('DELETE FROM artifact_public_links').run()
    expect((await visit(`${url}/manifest.webmanifest`)).status).toBe(404)
    expect(await (await visit(url)).text()).not.toContain('manifest')
  })

  it('is limited per address', async () => {
    const { url } = await makePublic(await create())
    const keys: string[] = []
    const busy = {
      ...on,
      PUBLIC_PAGE_LIMITER: {
        limit: async ({ key }: { key: string }) => ({ success: keys.push(key) < 2 })
      }
    } as Env
    const from = { 'cf-connecting-ip': '192.0.2.1' }
    expect((await visit(url, busy, from)).status).toBe(200)
    expect((await visit(`${url}/page`, busy, from)).status).toBe(429)
    expect(keys).toEqual(['192.0.2.1', '192.0.2.1'])
  })
})

describe('who decides', () => {
  it('only the owner can make, move or remove a link', async () => {
    const id = await create()
    const { currentRevId } = await detail('alice', id)
    expect((await put('bob', id, currentRevId)).status).toBe(404)
    await api('alice', 'PUT', `/artifacts/${id}/grants/user/pu-bob`, { level: 'edit' })
    expect((await put('bob', id, currentRevId)).status).toBe(403)
    expect((await put('admin', id, currentRevId)).status).toBe(404)
    const { url } = await makePublic(id)
    expect((await remove('bob', id)).status).toBe(403)
    expect(await statuses(url)).toEqual([200, 200])
    // Nor does anyone else hear of it on the page.
    expect(await detail('bob', id)).toMatchObject({ isPublic: null, publicAccess: null })
    expect(await detail('alice', id)).toMatchObject({ isPublic: true })
  })

  it('needs the CSRF token and a version of this page', async () => {
    const id = await create()
    const { currentRevId } = await detail('alice', id)
    const path = `/artifacts/${id}/public-link`
    const forged = await api('alice', 'PUT', path, { revisionId: currentRevId }, on, 'wrong')
    expect(forged.status).toBe(403)
    const other = (await detail('alice', await create())).currentRevId
    expect((await put('alice', id, other)).status).toBe(404)
    expect((await put('alice', id, 'nope')).status).toBe(404)
    expect(await audited(id)).toEqual([])
  })

  it('no tool can, and the owner’s agent says that the page is public', async () => {
    const id = await create()
    const share = SHARED_BUILTINS.find((t) => t.name === 'share_artifact')
    const publish = SHARED_BUILTINS.find((t) => t.name === 'publish_artifact')
    const user: McpProps = { userId: uid('alice'), email: 'alice@pu.test', role: 'user' }
    expect(JSON.stringify(share?.inputShape?.visibility)).not.toContain('public')

    const link = await makePublic(id)
    const res = await publish?.run({ artifact: id, html: '<p>leak' }, { env: on, user })
    expect(JSON.stringify(res?.structuredContent)).toContain('public link')
    expect(await (await visit(`${link.url}/page`)).text()).not.toContain('leak')
  })
})

describe('the link ends', () => {
  it('when its owner removes it, and a new one has another address', async () => {
    const id = await create()
    const { url } = await makePublic(id)
    expect((await remove('alice', id)).status).toBe(204)
    expect((await remove('alice', id)).status).toBe(204)
    expect(await statuses(url)).toEqual([404, 404])
    expect((await makePublic(id)).url).not.toBe(url)
    expect(await statuses(url)).toEqual([404, 404])
    expect(await audited(id)).toEqual(['create', 'remove', 'create'])
  })

  it('when an admin removes it, who can open nothing else', async () => {
    const id = await create()
    const { url } = await makePublic(id)
    const list = (await (await api('admin', 'GET', '/admin/artifacts')).json()) as AdminArtifact[]
    expect(list[0]?.publicLink?.url).toBe(url)
    const path = `/admin/artifacts/${id}/public-link`
    expect((await api('bob', 'DELETE', path)).status).toBe(403)
    expect((await api('admin', 'DELETE', path)).status).toBe(204)
    expect(await statuses(url)).toEqual([404, 404])
  })

  it('when the artifact is deleted or handed over', async () => {
    const [a, b] = [await create(), await create()]
    const [first, second] = [await makePublic(a), await makePublic(b)]
    await api('alice', 'DELETE', `/artifacts/${a}`)
    expect(await statuses(first.url)).toEqual([404, 404])
    await api('alice', 'POST', `/artifacts/${b}/transfer`, { userId: 'pu-bob' })
    expect(await statuses(second.url)).toEqual([404, 404])
    expect((await detail('bob', b)).publicAccess).toEqual({ link: null })
    expect(await audited(b)).toEqual(['create', 'remove'])
  })

  it('while its owner is suspended, and when the account is deleted', async () => {
    const { url } = await makePublic(await create())
    await setUserStatus(on, uid('alice'), 'suspended')
    expect(await statuses(url)).toEqual([404, 404])
    await setUserStatus(on, uid('alice'), 'active')
    expect(await statuses(url)).toEqual([200, 200])
    await deleteUser(on, uid('alice'), uid('admin'))
    expect(await statuses(url)).toEqual([404, 404])
  })

  it('while the deployment does not allow them', async () => {
    const id = await create()
    const { url, revisionId } = await makePublic(id)
    expect(await statuses(url, off)).toEqual([404, 404])
    expect((await put('alice', id, revisionId, off)).status).toBe(404)
    expect(await detail('alice', id, off)).toMatchObject({ isPublic: false, publicAccess: null })
  })
})
