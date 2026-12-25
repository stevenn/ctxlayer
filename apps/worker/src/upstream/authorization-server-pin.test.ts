import { describe, expect, it } from 'vitest'
import { sameAuthorizationServer } from '@ctxlayer/shared'
import {
  AuthorizationServerChangedError,
  assertAuthorizationServerPinned,
  pinnedAuthorizationServer
} from './authorization-server-pin'
import { carryAuthorizationServerPin } from './admin-config'

describe('sameAuthorizationServer', () => {
  it('ignores host case, default port and trailing slashes', () => {
    expect(sameAuthorizationServer('https://Auth.Example.com/', 'https://auth.example.com')).toBe(true)
    expect(sameAuthorizationServer('https://auth.example.com:443/t1/', 'https://auth.example.com/t1')).toBe(true)
  })
  it('tells apart hosts, ports, schemes and tenant paths', () => {
    expect(sameAuthorizationServer('https://auth.example.com', 'https://auth.example.org')).toBe(false)
    expect(sameAuthorizationServer('https://auth.example.com', 'https://auth.example.com:8443')).toBe(false)
    expect(sameAuthorizationServer('https://auth.example.com/t1', 'https://auth.example.com/t2')).toBe(false)
    expect(sameAuthorizationServer('https://auth.example.com.evil.test', 'https://auth.example.com')).toBe(false)
    expect(sameAuthorizationServer('not a url', 'not a url')).toBe(false)
  })
})

describe('authorization-server pin', () => {
  const stamped = { oauth: { client_info: { client_id: 'c', issuer: 'https://auth.example.com' } } }

  it('uses the explicit pin, else the server the registration was made with', () => {
    expect(pinnedAuthorizationServer({ oauth: { authorizationServer: 'https://a.example' } })).toBe(
      'https://a.example'
    )
    expect(pinnedAuthorizationServer(stamped)).toBe('https://auth.example.com')
    expect(
      pinnedAuthorizationServer({
        oauth: { authorizationServer: 'https://a.example', client_info: { issuer: 'https://b.example' } }
      })
    ).toBe('https://a.example')
    expect(pinnedAuthorizationServer({ oauth: { client_info: { client_id: 'c' } } })).toBeNull()
    expect(pinnedAuthorizationServer({})).toBeNull()
  })

  it('refuses a different server and lets the approved or a first one through', () => {
    expect(() => assertAuthorizationServerPinned(stamped, 'https://auth.example.com/')).not.toThrow()
    expect(() => assertAuthorizationServerPinned({}, 'https://anything.example')).not.toThrow()
    expect(() => assertAuthorizationServerPinned(stamped, 'https://evil.example')).toThrow(
      AuthorizationServerChangedError
    )
  })

  it('keeps host names out of the error message that may reach a log line or a client', () => {
    try {
      assertAuthorizationServerPinned(stamped, 'https://evil.example')
    } catch (err) {
      expect((err as Error).message).not.toMatch(/evil|auth\.example/)
      expect((err as AuthorizationServerChangedError).found).toBe('https://evil.example')
    }
  })
})

describe('carryAuthorizationServerPin', () => {
  const current = { oauth: { authorizationServer: 'https://auth.example.com' } }

  it('re-attaches the pin to an edit that left it out', () => {
    expect(carryAuthorizationServerPin({ grantLifetimeDays: 14 }, current, true)).toEqual({
      grantLifetimeDays: 14,
      oauth: { authorizationServer: 'https://auth.example.com' }
    })
    expect(carryAuthorizationServerPin(undefined, current, true)).toBeUndefined()
  })

  it('leaves an admin-approved different server as sent', () => {
    const approved = { oauth: { authorizationServer: 'https://new.example.com' } }
    expect(carryAuthorizationServerPin(approved, current, true)).toEqual(approved)
  })

  it('drops the pin when the upstream moves or leaves OAuth — even on a URL-only edit', () => {
    expect(carryAuthorizationServerPin(undefined, current, false)).toEqual({ oauth: {} })
    expect(
      carryAuthorizationServerPin(
        { grantLifetimeDays: 14, oauth: { authorizationServer: 'https://auth.example.com/' } },
        current,
        false
      )
    ).toEqual({ grantLifetimeDays: 14, oauth: {} })
  })

  it('treats the server a registration was made with as the pin to drop', () => {
    const registered = { oauth: { client_info: { client_id: 'c', issuer: 'https://auth.example.com' } } }
    // The drawer round-trips the surfaced pin; a moved upstream must not keep it.
    expect(
      carryAuthorizationServerPin(
        { oauth: { authorizationServer: 'https://auth.example.com' } },
        registered,
        false
      )
    ).toEqual({ oauth: {} })
  })

  it('never adds a pin to a pre-registered client', () => {
    const fixed = {
      oauth: { clientId: 'x', authorizeUrl: 'https://i.example/a', tokenUrl: 'https://i.example/t' }
    }
    expect(carryAuthorizationServerPin(fixed, current, true)).toEqual(fixed)
  })
})
