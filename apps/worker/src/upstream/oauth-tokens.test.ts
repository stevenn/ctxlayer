import { describe, expect, it } from 'vitest'
import type { OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js'
import type { Env } from '../env'
import { openStoredTokens, prepareStoredTokens } from './oauth-tokens'

const env = { ENCRYPTION_KEY: 'JxQK0aw3pPRtKwhsoa3J9wQVcYAvkjbqcCpPjC4Sh7M=' } as Env

describe('stored tokens keep their authorization-server stamp', () => {
  it('round-trips the issuer the SDK stamped on saveTokens', async () => {
    // The SDK compares this against the authorization server discovery names
    // now; without it a refresh token would be posted to whichever server an
    // upstream's metadata points at next.
    const stamped = {
      access_token: 'a',
      refresh_token: 'r',
      token_type: 'Bearer',
      expires_in: 3600,
      issuer: 'https://as.example'
    } as OAuthTokens
    const { sealed } = await prepareStoredTokens(env, stamped, async () => undefined)
    const back = (await openStoredTokens(env, sealed, 'test')) as OAuthTokens & { issuer?: string }
    expect(back.issuer).toBe('https://as.example')
    expect(back.refresh_token).toBe('r')
  })

  it('leaves it absent when there was none (static + git flows, older rows)', async () => {
    const { sealed } = await prepareStoredTokens(
      env,
      { access_token: 'a', token_type: 'Bearer' },
      async () => undefined
    )
    const back = (await openStoredTokens(env, sealed, 'test')) as OAuthTokens & { issuer?: string }
    expect('issuer' in back).toBe(false)
  })
})
