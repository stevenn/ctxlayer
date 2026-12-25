/**
 * Unit tests for the parts of UpstreamOAuthProvider that don't talk to
 * an MCP upstream — clientMetadata shape, state-token stability,
 * verifier KV round-trip, token seal/open round-trip.
 *
 * The actual auth(provider, ...) orchestration is exercised end-to-end
 * via the OAuth start/callback routes; mocking the SDK here would
 * mostly assert that the mock behaves the way we mocked it.
 */
import { describe, expect, it } from 'vitest'
import { UpstreamOAuthProvider, mergeRefreshableTokens } from './oauth-provider'
import type { Env } from '../env'
import type { UpstreamServerRow } from '../db/queries/upstreams'

const ENCRYPTION_KEY = 'JxQK0aw3pPRtKwhsoa3J9wQVcYAvkjbqcCpPjC4Sh7M='

function makeKv() {
  const store = new Map<string, string>()
  return {
    store,
    kv: {
      async get(key: string) {
        return store.has(key) ? store.get(key)! : null
      },
      async put(key: string, value: string, _opts?: unknown) {
        store.set(key, value)
      },
      async delete(key: string) {
        store.delete(key)
      }
    }
  }
}

interface MutableUpstream {
  row: UpstreamServerRow
  credByUser: Map<
    string,
    { ciphertext: Uint8Array; iv: Uint8Array; keyVersion: number; kind: 'bearer' | 'oauth' }
  >
}

function makeUpstream(): MutableUpstream {
  const row: UpstreamServerRow = {
    id: 'u1',
    slug: 'notion',
    display_name: 'Notion',
    transport: 'streamable_http',
    url: 'https://mcp.notion.com/mcp',
    auth_strategy: 'user_oauth',
    auth_config: '{}',
    enabled: 1,
    created_at: 1700000000,
    updated_at: 1700000000,
    observed_grant_days: null,
    owner_user_id: null
  }
  return { row, credByUser: new Map() }
}

function makeEnv(state: MutableUpstream, kv: ReturnType<typeof makeKv>['kv']): Env {
  const env: Partial<Env> = {
    ENCRYPTION_KEY,
    PUBLIC_BASE_URL: 'https://ctxlayer.example/',
    OAUTH_KV: kv as unknown as Env['OAUTH_KV'],
    DB: {
      prepare(sql: string) {
        return {
          bind(...binds: unknown[]) {
            return {
              async first() {
                if (sql.includes('FROM user_credentials')) {
                  const [userId] = binds as [string, string]
                  const c = state.credByUser.get(userId)
                  if (!c) return null
                  return {
                    user_id: userId,
                    upstream_id: state.row.id,
                    kind: c.kind,
                    ciphertext: c.ciphertext,
                    iv: c.iv,
                    key_version: c.keyVersion,
                    created_at: 0,
                    updated_at: 0
                  }
                }
                return null
              },
              async all() {
                return { results: [] }
              },
              async run() {
                if (sql.startsWith('INSERT INTO user_credentials')) {
                  const [userId, _id, kind, ciphertext, iv, keyVersion] = binds as [
                    string,
                    string,
                    'bearer' | 'oauth',
                    Uint8Array,
                    Uint8Array,
                    number
                  ]
                  state.credByUser.set(userId, { kind, ciphertext, iv, keyVersion })
                }
                if (sql.startsWith('UPDATE upstream_servers')) {
                  // Capture an auth_config update.
                  for (let i = 0; i < binds.length - 1; i++) {
                    const v = binds[i]
                    if (typeof v === 'string' && v.startsWith('{')) {
                      state.row.auth_config = v
                    }
                  }
                }
                return { success: true, meta: {} }
              }
            }
          }
        }
      },
      async batch() {
        return []
      }
    } as unknown as Env['DB']
  }
  return env as Env
}

describe('UpstreamOAuthProvider', () => {
  it('returns a stable redirect_uri based on PUBLIC_BASE_URL', () => {
    const up = makeUpstream()
    const env = makeEnv(up, makeKv().kv)
    const p = new UpstreamOAuthProvider(env, up.row, 'user-1')
    expect(p.redirectUrl).toBe('https://ctxlayer.example/api/upstreams/oauth/callback')
    expect(p.clientMetadata.redirect_uris).toEqual([p.redirectUrl])
    expect(p.clientMetadata.grant_types).toEqual(['authorization_code', 'refresh_token'])
    expect(p.clientMetadata.token_endpoint_auth_method).toBe('none')
  })

  it('state() is stable within an instance, fresh across instances', () => {
    const up = makeUpstream()
    const env = makeEnv(up, makeKv().kv)
    const a = new UpstreamOAuthProvider(env, up.row, 'user-1')
    expect(a.state()).toBe(a.state())
    const b = new UpstreamOAuthProvider(env, up.row, 'user-1')
    expect(b.state()).not.toBe(a.state())
  })

  it('saveCodeVerifier writes a row keyed by state, codeVerifier reads it back', async () => {
    const up = makeUpstream()
    const { kv, store } = makeKv()
    const env = makeEnv(up, kv)
    const provider = new UpstreamOAuthProvider(env, up.row, 'user-1')
    const state = provider.state()
    await provider.saveCodeVerifier('the-verifier')
    expect(store.has(`outbound:verifier:${state}`)).toBe(true)
    expect(await provider.codeVerifier()).toBe('the-verifier')
  })

  it('callback-side provider reads the verifier the start-side wrote', async () => {
    const up = makeUpstream()
    const { kv } = makeKv()
    const env = makeEnv(up, kv)
    const start = new UpstreamOAuthProvider(env, up.row, 'user-1')
    const state = start.state()
    await start.saveCodeVerifier('v-1')

    const callback = new UpstreamOAuthProvider(env, up.row, 'user-1', state)
    expect(callback.state()).toBe(state)
    expect(await callback.codeVerifier()).toBe('v-1')
  })

  it('saveTokens seals + stores, tokens() decrypts back', async () => {
    const up = makeUpstream()
    const env = makeEnv(up, makeKv().kv)
    const provider = new UpstreamOAuthProvider(env, up.row, 'user-1')
    await provider.saveTokens({
      access_token: 'at',
      token_type: 'Bearer',
      refresh_token: 'rt',
      scope: 'read write',
      expires_in: 3600
    })
    const out = await provider.tokens()
    expect(out?.access_token).toBe('at')
    expect(out?.refresh_token).toBe('rt')
    expect(out?.scope).toBe('read write')
    // expires_in survives the round-trip approximately (we re-derive it
    // from the persisted absolute expires_at). Allow a small skew.
    expect(out?.expires_in).toBeGreaterThan(3590)
    expect(out?.expires_in).toBeLessThanOrEqual(3600)
  })

  it('tokens() returns undefined when no credential row exists', async () => {
    const up = makeUpstream()
    const env = makeEnv(up, makeKv().kv)
    const provider = new UpstreamOAuthProvider(env, up.row, 'no-one')
    expect(await provider.tokens()).toBeUndefined()
  })

  it('saveClientInformation persists into upstream auth_config.oauth', async () => {
    const up = makeUpstream()
    const env = makeEnv(up, makeKv().kv)
    const provider = new UpstreamOAuthProvider(env, up.row, 'user-1')
    await provider.saveClientInformation({
      client_id: 'cid',
      client_secret: 'csec',
      redirect_uris: ['https://ctxlayer.example/api/upstreams/oauth/callback']
    })
    // The whole registration lands under `client_info` and nowhere else —
    // the flat client_id/client_secret mirror was write-only and is gone.
    const cfg = JSON.parse(up.row.auth_config) as {
      oauth?: { client_id?: string; client_secret?: string; client_info?: { client_id?: string } }
    }
    expect(cfg.oauth?.client_info?.client_id).toBe('cid')
    expect(cfg.oauth?.client_id).toBeUndefined()
    expect(cfg.oauth?.client_secret).toBeUndefined()
    // And clientInformation() reads it back.
    const info = await provider.clientInformation()
    expect(info?.client_id).toBe('cid')
  })

  it('pins the authorization server with the first registration, and keeps an approved one', async () => {
    const state = makeUpstream()
    const env = makeEnv(state, makeKv().kv)
    const provider = new UpstreamOAuthProvider(env, state.row, 'user-1')
    await provider.saveDiscoveryState({ authorizationServerUrl: 'https://auth.notion.example' })
    await provider.saveClientInformation({ client_id: 'c1', redirect_uris: ['https://x/cb'] })
    expect(JSON.parse(state.row.auth_config).oauth.authorizationServer).toBe(
      'https://auth.notion.example'
    )
    // A later registration never overwrites what was approved.
    const again = new UpstreamOAuthProvider(env, state.row, 'user-2')
    await again.saveDiscoveryState({ authorizationServerUrl: 'https://auth.notion.example/' })
    await again.saveClientInformation({ client_id: 'c2', redirect_uris: ['https://x/cb'] })
    expect(JSON.parse(state.row.auth_config).oauth.authorizationServer).toBe(
      'https://auth.notion.example'
    )
  })

  it('refuses a different authorization server before anything is sent to it', async () => {
    const state = makeUpstream()
    state.row.auth_config = JSON.stringify({
      oauth: { client_info: { client_id: 'c1', issuer: 'https://auth.notion.example' } }
    })
    const provider = new UpstreamOAuthProvider(makeEnv(state, makeKv().kv), state.row, 'user-1')
    const before = state.row.auth_config
    await expect(
      provider.saveDiscoveryState({ authorizationServerUrl: 'https://auth.attacker.example' })
    ).rejects.toThrow(/different authorization server/)
    expect(state.row.auth_config).toBe(before)
  })

  it('redirectToAuthorization captures the URL for the route layer to 302 to', () => {
    const up = makeUpstream()
    const env = makeEnv(up, makeKv().kv)
    const provider = new UpstreamOAuthProvider(env, up.row, 'user-1')
    expect(provider.capturedRedirect).toBeNull()
    provider.redirectToAuthorization(new URL('https://upstream.example/authorize?x=1'))
    expect(provider.capturedRedirect?.toString()).toBe('https://upstream.example/authorize?x=1')
  })

  it('saveTokens keeps the stored refresh_token when a later refresh omits it', async () => {
    const up = makeUpstream()
    const env = makeEnv(up, makeKv().kv)
    const provider = new UpstreamOAuthProvider(env, up.row, 'user-1')
    // Initial grant: full tokens incl. refresh_token + scope.
    await provider.saveTokens({
      access_token: 'at1',
      token_type: 'Bearer',
      refresh_token: 'rt1',
      scope: 'read write',
      expires_in: 3600
    })
    // Refresh that returns a NEW access token but NO refresh_token (the
    // provider keeps the old one valid). This must NOT wipe rt1.
    await provider.saveTokens({
      access_token: 'at2',
      token_type: 'Bearer',
      expires_in: 3600
    })
    const out = await provider.tokens()
    expect(out?.access_token).toBe('at2') // new access token took effect
    expect(out?.refresh_token).toBe('rt1') // refresh_token preserved
    expect(out?.scope).toBe('read write') // scope preserved
  })
})

describe('mergeRefreshableTokens', () => {
  it('uses the incoming refresh_token when present (rotation)', () => {
    const out = mergeRefreshableTokens(
      { access_token: 'a', token_type: 'Bearer', refresh_token: 'NEW' },
      { access_token: 'old', token_type: 'Bearer', refresh_token: 'OLD' }
    )
    expect(out.refresh_token).toBe('NEW')
  })

  it('preserves the prior refresh_token + scope when the refresh omits them', () => {
    const out = mergeRefreshableTokens(
      { access_token: 'a', token_type: 'Bearer' },
      { access_token: 'old', token_type: 'Bearer', refresh_token: 'OLD', scope: 'read write' }
    )
    expect(out.refresh_token).toBe('OLD')
    expect(out.scope).toBe('read write')
  })

  it('is undefined when neither side has a refresh_token', () => {
    const out = mergeRefreshableTokens({ access_token: 'a', token_type: 'Bearer' }, undefined)
    expect(out.refresh_token).toBeUndefined()
  })
})
