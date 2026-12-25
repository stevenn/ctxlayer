import { describe, expect, it } from 'vitest'
import type { AdminUpstreamRow } from '@ctxlayer/shared'
import { signsEveryoneOut } from './SetupForm'
import { nextSteps } from './OverviewTab'

const row = (over: Partial<AdminUpstreamRow> = {}): AdminUpstreamRow => ({
  id: 'u1',
  slug: 'up-x',
  displayName: 'X',
  transport: 'streamable_http',
  url: 'https://mcp.example.com/mcp',
  authStrategy: 'user_oauth',
  authConfig: {},
  enabled: true,
  visibility: [],
  toolsCount: 0,
  toolsCachedAt: null,
  currentUserConnected: false,
  sharedCredentialConfigured: false,
  clientSecretConfigured: false,
  observedGrantDays: null,
  private: false,
  oauthRedirectUri: 'https://ctx.test/api/upstreams/oauth/callback',
  createdAt: 1,
  updatedAt: 1,
  ...over
})

const values = (over: Record<string, unknown> = {}) => ({
  displayName: 'X',
  transport: 'streamable_http' as const,
  url: 'https://mcp.example.com/mcp',
  authStrategy: 'user_oauth' as const,
  oauth: { clientId: '', authorizeUrl: '', tokenUrl: '', scope: '', secret: '' },
  enabled: true,
  ...over
})

describe('signsEveryoneOut', () => {
  it('stays quiet for a rename or a new path on the same host', () => {
    const v = values({ displayName: 'Y', url: 'https://mcp.example.com/v2/mcp' })
    expect(signsEveryoneOut(row(), v as never)).toBe(false)
  })
  it('warns when the host changes', () => {
    expect(signsEveryoneOut(row(), values({ url: 'https://other.example.com/mcp' }) as never)).toBe(
      true
    )
  })
  it('warns when the sign-in type changes', () => {
    expect(signsEveryoneOut(row(), values({ authStrategy: 'user_bearer' }) as never)).toBe(true)
  })
  it('warns when sign-in moves to a hand-registered app', () => {
    const oauth = {
      clientId: 'abc',
      authorizeUrl: 'https://login.example.com/authorize',
      tokenUrl: 'https://login.example.com/token',
      scope: '',
      secret: ''
    }
    const v = values({ authStrategy: 'user_oauth_static', oauth })
    expect(signsEveryoneOut(row(), v as never)).toBe(true)
  })
})

describe('nextSteps', () => {
  it('walks a new upstream from connect to access', () => {
    const steps = nextSteps(row())
    expect(steps[0]).toMatch(/Connect your own account/)
    expect(steps[1]).toMatch(/Access tab/)
  })
  it('asks for the shared token first', () => {
    expect(nextSteps(row({ authStrategy: 'shared_bearer' }))[0]).toMatch(/shared token/)
  })
  it('has nothing to say once it is in use', () => {
    const ready = row({
      toolsCount: 4,
      currentUserConnected: true,
      visibility: [{ kind: 'everyone' }] as never
    })
    expect(nextSteps(ready)).toEqual([])
  })
})
