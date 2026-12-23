import { createExecutionContext, env } from 'cloudflare:test'
import type { UserSearchResult } from '@ctxlayer/shared'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { app } from '../../src/app'
import { signSession } from '../../src/auth/session'
import { upsertUser } from '../../src/db/queries/users'
import type { Env } from '../../src/env'
import { SHARED_BUILTINS } from '../../src/mcp/builtins'
import { accessDirectory, resetAccessDirectory } from '../../src/people/access-directory'

/** People search over ctxlayer's accounts and the Cloudflare Access user list. */

const APP = 'https://ctxlayer-people.test'
const SECRET = 'people-integration-secret'
const CSRF = 'csrf-people'
const TOKEN = 'directory-token'
const on = {
  ...(env as unknown as Record<string, unknown>),
  PUBLIC_BASE_URL: APP,
  ARTIFACT_PUBLIC_URL: 'https://pages.ctxlayer-people.test',
  SESSION_COOKIE_SECRET: SECRET,
  CF_ACCESS_TEAM_DOMAIN: 'team.cloudflareaccess.com',
  CF_ACCESS_AUD: 'aud',
  CF_ACCESS_ACCOUNT_ID: 'acct',
  CF_ACCESS_API_TOKEN: TOKEN
} as unknown as Env
const off = { ...on, CF_ACCESS_API_TOKEN: undefined } as Env

const DIRECTORY = [
  { email: 'Ann@pp.test', name: 'Ann Peeters' },
  { email: 'jose@pp.test', name: 'José  Maes' },
  { email: 'jan.one@pp.test', name: 'Jan Claes' },
  { email: 'jan.two@pp.test', name: 'Jan Claes' },
  { email: 'noname@pp.test', name: '' },
  { email: '', name: 'A service' }
]
const access = vi.fn<typeof fetch>()

async function call(method: string, path: string, body?: unknown, e: Env = on) {
  const cookie = await signSession({ userId: 'pp-ann', role: 'user', epoch: 0 }, SECRET)
  return app.request(
    `${APP}/api/users${path}`,
    {
      method,
      headers: {
        cookie: `__Host-ctx_session=${cookie}; __Host-ctx_csrf=${CSRF}`,
        origin: APP,
        'x-csrf': CSRF,
        'content-type': 'application/json'
      },
      body: body === undefined ? undefined : JSON.stringify(body)
    },
    e,
    createExecutionContext()
  )
}
const search = async (q: string, e: Env = on) =>
  (await (
    await call('GET', `?q=${encodeURIComponent(q)}`, undefined, e)
  ).json()) as UserSearchResult
const emails = async (q: string, e?: Env) => (await search(q, e)).map((p) => p.email)
const add = async (email: string) => {
  const res = await call('POST', '', { email })
  return res.status === 200 ? ((await res.json()) as { id: string }).id : res.status
}
const user = (id: string) =>
  on.DB.prepare('SELECT * FROM users WHERE id = ?1').bind(id).first<Record<string, unknown>>()
const signIn = (sub: string, email: string) =>
  upsertUser(on, { idp: 'access', idpSub: sub, email, name: null, avatarUrl: null })

beforeEach(async () => {
  resetAccessDirectory()
  access.mockReset()
  access.mockImplementation(async () => Response.json({ success: true, result: DIRECTORY }))
  vi.stubGlobal('fetch', access)
  await on.DB.batch([
    on.DB.prepare('DELETE FROM artifacts'),
    on.DB.prepare('DELETE FROM users'),
    on.DB.prepare(
      `INSERT INTO users (id, email, name, idp, idp_sub, role, status, created_at) VALUES
         ('pp-ann', 'ann@pp.test', NULL, 'access', 'sub-ann', 'user', 'active', 0),
         ('pp-gus', 'gus@pp.test', 'Gus Other', 'github', 'gh-gus', 'user', 'active', 0)`
    )
  ])
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('people search', () => {
  it('finds by name or address, with and without an account, and only once', async () => {
    expect(await search('peet')).toEqual([
      { id: 'pp-ann', email: 'ann@pp.test', name: 'Ann Peeters' }
    ])
    expect(await search('maes jose')).toEqual([
      { id: null, email: 'jose@pp.test', name: 'José Maes' }
    ])
    expect(await emails('jan.t')).toEqual(['jan.two@pp.test'])
    expect(await emails('jan.one@pp')).toEqual(['jan.one@pp.test'])
    expect(await emails('test')).toEqual([])
    expect(await emails('gus')).toEqual(['gus@pp.test'])
    expect(await emails('service')).toEqual([])
    expect(await emails('j')).toEqual([])
    expect(await emails('..')).toEqual([])
  })

  it('gives everyone when nothing is asked, for the app to search in', async () => {
    const all = (await (await call('GET', '')).json()) as UserSearchResult
    expect(all).toHaveLength(6)
    expect(all).toContainEqual({ id: null, email: 'jose@pp.test', name: 'José Maes' })
    expect(await emails('')).toEqual([])
  })

  it('asks Access once for several searches, with the token only in the header', async () => {
    await search('ann')
    await search('jose')
    expect(access).toHaveBeenCalledTimes(1)
    const [url, init] = access.mock.calls[0]!
    expect(String(url)).toContain('/accounts/acct/access/users?')
    expect(String(url)).not.toContain(TOKEN)
    expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${TOKEN}`)
  })

  it('reads every page of a long list', async () => {
    const page = Array.from({ length: 1000 }, (_, i) => ({ email: `p${i}@pp.test`, name: `P${i}` }))
    access.mockImplementationOnce(async () => Response.json({ result: page }))
    expect(await emails('jose')).toEqual(['jose@pp.test'])
    expect(access).toHaveBeenCalledTimes(2)
  })

  it('still finds accounts when Access fails, and does not ask again at once', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    access.mockImplementation(async () => new Response(`bad ${TOKEN}`, { status: 403 }))
    expect(await emails('gus')).toEqual(['gus@pp.test'])
    expect(await emails('jose')).toEqual([])
    expect(access).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(log.mock.calls)).not.toContain(TOKEN)
    log.mockRestore()
  })

  it('keeps the last list when a later fetch fails', async () => {
    vi.spyOn(console, 'error').mockImplementationOnce(() => {})
    await accessDirectory(on)
    access.mockRejectedValue(new TypeError('offline'))
    expect((await accessDirectory(on, { fresh: true })).length).toBe(5)
  })

  it('searches only accounts when it is not configured', async () => {
    expect(await emails('an', off)).toEqual(['ann@pp.test'])
    expect(await emails('jose', off)).toEqual([])
    expect(access).not.toHaveBeenCalled()
  })
})

describe('names', () => {
  it('are stored on Access accounts, and a sign-in without a name keeps them', async () => {
    await search('ann')
    expect((await user('pp-ann'))?.name).toBe('Ann Peeters')
    expect((await user('pp-gus'))?.name).toBe('Gus Other')
    const { user: again } = await signIn('sub-ann', 'ann@pp.test')
    expect(again.name).toBe('Ann Peeters')
  })
})

describe('someone without an account', () => {
  it('gets one when picked, and takes it over at the first sign-in', async () => {
    const id = await add('jose@pp.test')
    expect(await user(id as string)).toMatchObject({
      name: 'José Maes',
      role: 'user',
      status: 'active',
      last_seen_at: null
    })
    expect(await add('JOSE@pp.test')).toBe(id)

    const { user: first } = await signIn('sub-jose', 'Jose@pp.test')
    expect(first).toMatchObject({ id, name: 'José Maes', idp_sub: 'sub-jose' })
    expect((await signIn('sub-jose', 'jose@pp.test')).user.id).toBe(id)
  })

  it('is not made for an address that Access does not know', async () => {
    expect(await add('stranger@pp.test')).toBe(404)
    expect(await add('x')).toBe(400)
  })

  it('keeps an account that was suspended before the first sign-in suspended', async () => {
    const id = await add('jose@pp.test')
    await on.DB.prepare(`UPDATE users SET status = 'suspended' WHERE id = ?1`).bind(id).run()
    expect((await signIn('sub-jose', 'jose@pp.test')).user.status).toBe('suspended')
  })

  it('is not taken over through another sign-in provider', async () => {
    await add('jose@pp.test')
    await expect(
      upsertUser(on, {
        idp: 'github',
        idpSub: 'email:jose@pp.test',
        email: 'jose@pp.test',
        name: null,
        avatarUrl: null
      })
    ).rejects.toThrow()
  })
})

describe('share_artifact by name', () => {
  const tool = async (name: string, args: unknown) => {
    const def = SHARED_BUILTINS.find((t) => t.name === name)!
    const who = { userId: 'pp-ann', email: 'ann@pp.test', role: 'user' as const }
    const res = await def.run(args, { env: on, user: who })
    // biome-ignore lint/suspicious/noExplicitAny: test-side view of a JSON result
    return { text: res.content.map((c) => c.text).join('\n'), data: res.structuredContent as any }
  }
  const create = async () =>
    (await tool('publish_artifact', { title: 'T', description: 'D', html: '<p>x' })).data
      .id as string
  const share = async (artifact: string, ...people: [string, string][]) =>
    tool('share_artifact', {
      artifact,
      people: people.map(([person, level]) => ({ person, level }))
    })
  const accounts = async () =>
    (await on.DB.prepare('SELECT COUNT(*) AS n FROM users').first<{ n: number }>())?.n

  it('takes a full name, also of someone without an account', async () => {
    const res = await share(await create(), ['jose maes', 'comment'], ['Gus Other', 'view'])
    expect(res.data.audience).toContain('José Maes <jose@pp.test> (can comment)')
    expect(res.data.audience).toContain('Gus Other <gus@pp.test> (can view)')
  })

  it('never guesses: part of a name or a shared name changes nothing', async () => {
    const id = await create()
    const part = await share(id, ['jose maes', 'view'], ['Peeters', 'view'])
    expect(part.text).toContain('Ann Peeters <ann@pp.test>')
    expect(part.text).toContain('Nothing was changed')
    const two = await share(id, ['Jan Claes', 'view'])
    expect(two.text).toContain('jan.one@pp.test, jan.two@pp.test')
    expect((await share(id, ['jose maes', 'view'], ['jose@pp.test', 'edit'])).text).toContain(
      'twice'
    )
    expect((await share(id, ['jose maes', 'none'])).text).toContain('has no access')
    expect(await accounts()).toBe(2)
  })
})
