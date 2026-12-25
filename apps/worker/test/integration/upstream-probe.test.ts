import { createExecutionContext, env } from 'cloudflare:test'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { app } from '../../src/app'
import { signSession } from '../../src/auth/session'
import type { Env } from '../../src/env'

/**
 * The "check this URL" endpoint makes the deployment fetch an address an
 * admin typed, and its answer seeds the authorization-server pin. Covers the
 * gate around it and the pin's life across admin edits.
 */

const BASE = 'https://ctxlayer-probe.test'
const SESSION_SECRET = 'probe-integration-secret'
const CSRF = 'csrf-probe'
const KEY = 'JxQK0aw3pPRtKwhsoa3J9wQVcYAvkjbqcCpPjC4Sh7M='
const MCP = 'https://mcp.vendor.test/mcp'
const AS = 'https://auth.vendor.test'

const testEnv = {
  ...(env as unknown as Record<string, unknown>),
  PUBLIC_BASE_URL: BASE,
  SESSION_COOKIE_SECRET: SESSION_SECRET,
  ENCRYPTION_KEY: KEY
} as unknown as Env

async function call(
  as: { id: string; role: 'admin' | 'user' },
  method: string,
  path: string,
  body?: unknown,
  csrf = true
): Promise<Response> {
  const cookie = await signSession({ userId: as.id, role: as.role, epoch: 0 }, SESSION_SECRET)
  return app.request(
    `${BASE}${path}`,
    {
      method,
      headers: {
        cookie: `__Host-ctx_session=${cookie}; __Host-ctx_csrf=${CSRF}`,
        origin: BASE,
        ...(csrf ? { 'x-csrf': CSRF } : {}),
        'content-type': 'application/json'
      },
      body: body === undefined ? undefined : JSON.stringify(body)
    },
    testEnv,
    createExecutionContext()
  )
}

const ADMIN = { id: 'pr-admin', role: 'admin' as const }
const MEMBER = { id: 'pr-member', role: 'user' as const }

const outbound = vi.fn<typeof fetch>()

function vendorAnswers(): void {
  const json = (b: unknown) =>
    new Response(JSON.stringify(b), { headers: { 'content-type': 'application/json' } })
  outbound.mockImplementation(async (input, init) => {
    const url = String(input instanceof Request ? input.url : input)
    if (url.startsWith(MCP) && init?.method === 'POST') {
      return new Response('', {
        status: 401,
        headers: {
          'www-authenticate': `Bearer resource_metadata="https://mcp.vendor.test/.well-known/oauth-protected-resource/mcp"`
        }
      })
    }
    if (url.endsWith('/.well-known/oauth-protected-resource/mcp')) {
      return json({ resource: MCP, authorization_servers: [AS] })
    }
    if (url === `${AS}/.well-known/oauth-authorization-server`) {
      return json({
        issuer: AS,
        authorization_endpoint: `${AS}/authorize`,
        token_endpoint: `${AS}/token`,
        registration_endpoint: `${AS}/register`,
        response_types_supported: ['code']
      })
    }
    return new Response('nope', { status: 404 })
  })
}

async function cleanup(): Promise<void> {
  await testEnv.DB.batch([
    testEnv.DB.prepare(`DELETE FROM user_credentials WHERE upstream_id LIKE 'pr-%'`),
    testEnv.DB.prepare(`DELETE FROM upstream_servers WHERE slug LIKE 'up-pr%'`),
    testEnv.DB.prepare(`DELETE FROM audit_log WHERE actor_id LIKE 'pr-%'`),
    testEnv.DB.prepare(`DELETE FROM users WHERE id LIKE 'pr-%'`)
  ])
}

beforeEach(async () => {
  await cleanup()
  await testEnv.DB.prepare(
    `INSERT INTO users (id, email, idp, idp_sub, role, created_at) VALUES
       ('pr-admin',  'admin@pr.test',  'github', 'pr-gh-admin',  'admin',  0),
       ('pr-member', 'member@pr.test', 'github', 'pr-gh-member', 'user',   0)`
  ).run()
  outbound.mockReset()
  vi.stubGlobal('fetch', outbound)
})

afterEach(async () => {
  vi.unstubAllGlobals()
  await cleanup()
})

const storedConfig = async (slug: string) =>
  JSON.parse(
    (await testEnv.DB.prepare(`SELECT auth_config FROM upstream_servers WHERE slug = ?1`)
      .bind(slug)
      .first<{ auth_config: string }>())!.auth_config
  )

describe('POST /api/admin/upstreams/probe', () => {
  it('is admin-only, needs the CSRF token, and dials nothing when refused', async () => {
    vendorAnswers()
    expect((await call(MEMBER, 'POST', '/api/admin/upstreams/probe', { url: MCP })).status).toBe(403)
    expect(
      (await call(ADMIN, 'POST', '/api/admin/upstreams/probe', { url: MCP }, false)).status
    ).toBe(403)
    expect(outbound).not.toHaveBeenCalled()
  })

  it('rejects this deployment and cleartext targets before dialling', async () => {
    vendorAnswers()
    const self = await call(ADMIN, 'POST', '/api/admin/upstreams/probe', { url: `${BASE}/mcp` })
    expect(self.status).toBe(400)
    expect(await self.json()).toMatchObject({ error: 'self_loop' })
    const plain = await call(ADMIN, 'POST', '/api/admin/upstreams/probe', {
      url: 'http://mcp.vendor.test/mcp'
    })
    expect(plain.status).toBe(400)
    expect(outbound).not.toHaveBeenCalled()
  })

  it('answers with the recommended setup and audits the host, not the path', async () => {
    vendorAnswers()
    const res = await call(ADMIN, 'POST', '/api/admin/upstreams/probe', {
      url: `${MCP}?tenant=secret-tenant`
    })
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({
      reachable: true,
      auth: 'required',
      oauth: { authorizationServer: AS, dynamicRegistration: true },
      recommended: { authStrategy: 'user_oauth', oauthMode: 'dcr' },
      redirectUri: `${BASE}/api/upstreams/oauth/callback`
    })
    const row = await testEnv.DB.prepare(
      `SELECT meta AS meta_json FROM audit_log WHERE actor_id = 'pr-admin' AND action = 'upstream.probe'`
    ).first<{ meta_json: string }>()
    expect(JSON.parse(row!.meta_json)).toMatchObject({ host: 'mcp.vendor.test', auth: 'required' })
    expect(row!.meta_json).not.toContain('secret-tenant')
  })
})

describe('authorization-server pin across admin edits', () => {
  async function create(): Promise<string> {
    const res = await call(ADMIN, 'POST', '/api/admin/upstreams', {
      slug: 'up-pr-vendor',
      displayName: 'Vendor',
      transport: 'streamable_http',
      url: MCP,
      authStrategy: 'user_oauth',
      authConfig: { oauth: { authorizationServer: AS } }
    })
    expect(res.status).toBe(201)
    return ((await res.json()) as { id: string }).id
  }

  it('is stored on create, shown to the admin, and survives an edit that omits it', async () => {
    const id = await create()
    const shown = (await (await call(ADMIN, 'GET', `/api/admin/upstreams/${id}`)).json()) as {
      authConfig: { oauth?: { authorizationServer?: string } }
    }
    expect(shown.authConfig.oauth?.authorizationServer).toBe(AS)
    const res = await call(ADMIN, 'PATCH', `/api/admin/upstreams/${id}`, {
      authConfig: { grantLifetimeDays: 14 }
    })
    expect(res.status).toBe(204)
    expect(await storedConfig('up-pr-vendor')).toMatchObject({
      grantLifetimeDays: 14,
      oauth: { authorizationServer: AS }
    })
  })

  it('is dropped when the upstream URL moves, and replaced when an admin approves another', async () => {
    const id = await create()
    await call(ADMIN, 'PATCH', `/api/admin/upstreams/${id}`, {
      authConfig: { oauth: { authorizationServer: 'https://auth2.vendor.test' } }
    })
    expect((await storedConfig('up-pr-vendor')).oauth.authorizationServer).toBe(
      'https://auth2.vendor.test'
    )
    await call(ADMIN, 'PATCH', `/api/admin/upstreams/${id}`, { url: 'https://other.vendor.test/mcp' })
    expect((await storedConfig('up-pr-vendor')).oauth?.authorizationServer).toBeUndefined()
  })

  it('cannot be pointed at this deployment', async () => {
    const id = await create()
    const res = await call(ADMIN, 'PATCH', `/api/admin/upstreams/${id}`, {
      authConfig: { oauth: { authorizationServer: `${BASE}/oauth` } }
    })
    expect(res.status).toBe(400)
    expect(await res.json()).toMatchObject({ error: 'self_loop' })
  })
})
