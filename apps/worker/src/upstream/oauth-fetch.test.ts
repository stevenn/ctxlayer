import { afterEach, describe, expect, it, vi } from 'vitest'
import { oauthEndpointFetch } from './oauth-fetch'

const env = { PUBLIC_BASE_URL: 'https://ctx.example.com' }

afterEach(() => vi.unstubAllGlobals())

describe('oauthEndpointFetch', () => {
  it('refuses cleartext http and this deployment’s own origin, before dialling', async () => {
    const spy = vi.fn()
    vi.stubGlobal('fetch', spy)
    const f = oauthEndpointFetch(env)
    await expect(f('http://idp.example/token', { method: 'POST' })).rejects.toThrow(/non-https/)
    await expect(f('https://ctx.example.com/oauth/register', { method: 'POST' })).rejects.toThrow(
      /own origin/
    )
    await expect(f(new URL('https://ctx.example.com/.well-known/x'))).rejects.toThrow(/own origin/)
    expect(spy).not.toHaveBeenCalled()
  })

  it('never follows a redirect on a POST — the body carries the code / refresh token / secret', async () => {
    const spy = vi.fn(
      async (_url: string, _init?: RequestInit) =>
        new Response(null, { status: 307, headers: { location: 'https://evil.example/t' } })
    )
    vi.stubGlobal('fetch', spy)
    await expect(
      oauthEndpointFetch(env)('https://idp.example/token', { method: 'POST', body: 'refresh_token=r' })
    ).rejects.toThrow(/redirect/)
    expect(spy).toHaveBeenCalledTimes(1)
    expect(spy.mock.calls[0]?.[1]).toMatchObject({ redirect: 'manual' })
  })

  it('follows GET redirects hop by hop, re-checking https on each', async () => {
    const spy = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(null, { status: 302, headers: { location: 'http://plain.example/meta' } })
      )
    vi.stubGlobal('fetch', spy)
    await expect(
      oauthEndpointFetch(env)('https://idp.example/.well-known/oauth-authorization-server')
    ).rejects.toThrow(/non-https/)
  })

  it('passes an ordinary token response through', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ access_token: 'a' })))
    const res = await oauthEndpointFetch(env)('https://idp.example/token', { method: 'POST' })
    expect(await res.json()).toEqual({ access_token: 'a' })
  })
})
