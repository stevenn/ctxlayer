import { describe, expect, it } from 'vitest'
import { hmacSign, signSession, verifySession } from '../auth/session'
import { b64urlEncode } from '../util/base64url'
import { signViewToken, VIEW_TOKEN_TTL_SECONDS, verifyViewToken } from './view-token'

const SECRET = 'test-secret'
const ref = { artifactId: 'a1', revisionId: 'r1' }

describe('view tokens', () => {
  it('round-trips until it expires', async () => {
    const { token, exp } = await signViewToken(ref, SECRET, 1000)
    expect(exp).toBe(1000 + VIEW_TOKEN_TTL_SECONDS)
    expect(await verifyViewToken(token, SECRET, exp - 1)).toMatchObject(ref)
    expect(await verifyViewToken(token, SECRET, exp)).toBeNull()
  })

  it('rejects a changed payload, another secret, and garbage', async () => {
    const { token } = await signViewToken(ref, SECRET)
    const other = b64urlEncode(
      new TextEncoder().encode(JSON.stringify({ ...ref, artifactId: 'a2', exp: 9e9 }))
    )
    expect(await verifyViewToken(`${other}.${token.split('.')[1]}`, SECRET)).toBeNull()
    expect(await verifyViewToken(token, 'other-secret')).toBeNull()
    for (const bad of ['', '.', 'x', 'x.y', '%%.%%']) {
      expect(await verifyViewToken(bad, SECRET)).toBeNull()
    }
  })

  it('is not interchangeable with a session cookie, in either direction', async () => {
    const { token } = await signViewToken(ref, SECRET)
    expect(await verifySession(token, SECRET)).toBeNull()
    const cookie = await signSession({ userId: 'u1', role: 'admin' }, SECRET)
    expect(await verifyViewToken(cookie, SECRET)).toBeNull()
  })

  it('needs the view prefix even when the payload has the right shape', async () => {
    const body = b64urlEncode(new TextEncoder().encode(JSON.stringify({ ...ref, exp: 9e9 })))
    for (const prefix of ['', 'artifact-upload:v1.']) {
      const sig = await hmacSign(prefix + body, SECRET)
      expect(await verifyViewToken(`${body}.${sig}`, SECRET)).toBeNull()
    }
    const sig = await hmacSign(`artifact-view:v1.${body}`, SECRET)
    expect(await verifyViewToken(`${body}.${sig}`, SECRET)).toMatchObject(ref)
  })
})
