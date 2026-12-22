/**
 * Short-lived signed tokens for the artifact host, which has no session: the
 * URL is the credential.
 *
 * Signed with the session secret over a PREFIXED string. The prefix is the
 * domain separation: a token of one kind does not verify as another kind, nor
 * as a session cookie, nor the reverse. Every kind needs its own prefix.
 */

import { hmacSign, hmacVerify } from '../auth/session'
import { b64urlDecode, b64urlEncode } from '../util/base64url'

export const nowSeconds = () => Math.floor(Date.now() / 1000)

type Fields<K extends string> = Record<K, string>

export function tokenKind<K extends string>(prefix: string, fields: readonly K[], ttl: number) {
  return {
    async sign(
      values: Fields<K>,
      secret: string,
      now = nowSeconds()
    ): Promise<{ token: string; exp: number }> {
      const exp = now + ttl
      const picked = Object.fromEntries(fields.map((f) => [f, values[f]]))
      const body = b64urlEncode(new TextEncoder().encode(JSON.stringify({ ...picked, exp })))
      return { token: `${body}.${await hmacSign(prefix + body, secret)}`, exp }
    },

    async verify(
      token: string,
      secret: string,
      now = nowSeconds()
    ): Promise<(Fields<K> & { exp: number }) | null> {
      const dot = token.indexOf('.')
      if (dot <= 0) return null
      const body = token.slice(0, dot)
      if (!(await hmacVerify(prefix + body, token.slice(dot + 1), secret))) return null
      try {
        const p = JSON.parse(new TextDecoder().decode(b64urlDecode(body)))
        const valid =
          fields.every((f) => typeof p[f] === 'string') && typeof p.exp === 'number' && p.exp > now
        return valid ? p : null
      } catch {
        return null
      }
    }
  }
}
