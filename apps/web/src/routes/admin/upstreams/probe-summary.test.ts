import { describe, expect, it } from 'vitest'
import type { ProbeUpstreamResponse } from '@ctxlayer/shared'
import { describeProbe, recommendedFormStrategy } from './probe-summary'

const base: ProbeUpstreamResponse = {
  reachable: true,
  transport: 'streamable_http',
  auth: 'required',
  serverName: null,
  oauth: {
    authorizationServer: 'https://auth.vendor.example/tenant',
    dynamicRegistration: true,
    authorizeUrl: 'https://auth.vendor.example/authorize',
    tokenUrl: 'https://auth.vendor.example/token',
    scopes: []
  },
  recommended: { transport: 'streamable_http', authStrategy: 'user_oauth', oauthMode: 'dcr' },
  redirectUri: 'https://ctx.example.com/api/upstreams/oauth/callback',
  problem: null
}

describe('probe summary', () => {
  it('maps a result to the form option, splitting the two OAuth modes', () => {
    expect(recommendedFormStrategy(base)).toBe('user_oauth')
    expect(
      recommendedFormStrategy({
        ...base,
        recommended: { transport: 'sse', authStrategy: 'user_oauth', oauthMode: 'static' }
      })
    ).toBe('user_oauth_static')
    expect(recommendedFormStrategy({ ...base, reachable: false, recommended: null })).toBeNull()
  })

  it('names the sign-in host and says whether anything is left to set up', () => {
    expect(describeProbe(base)).toMatchObject({ ok: true })
    expect(describeProbe(base).text).toContain('auth.vendor.example')
    expect(describeProbe(base).text).toContain('nothing else to set up')
    const manual = describeProbe({
      ...base,
      oauth: base.oauth && { ...base.oauth, dynamicRegistration: false }
    })
    expect(manual.text).toContain('redirect URL')
  })

  it('explains a failed check in plain words', () => {
    const failed = describeProbe({
      ...base,
      reachable: false,
      oauth: null,
      recommended: null,
      problem: 'login_redirect'
    })
    expect(failed.ok).toBe(false)
    expect(failed.text).toContain('login page')
  })
})
