import { createExecutionContext, env, waitOnExecutionContext } from 'cloudflare:test'
import type { Inbox } from '@ctxlayer/shared'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { app } from '../../src/app'
import { signSession } from '../../src/auth/session'
import type { Env } from '../../src/env'
import { sendWaiting } from '../../src/notifications/email'
import { b64urlEncode } from '../../src/util/base64url'

/** The address for mail is not who someone is: docs/plan/R-notifications.md, "The address". */

const APP = 'https://ctx.contact.test'
const TEAM = 'contact.cloudflareaccess.com'
const SECRET = 'contact-email-secret'
const LOGIN = 'ann@login.test'

// biome-ignore lint/suspicious/noExplicitAny: what was given to the binding
let sent: any[] = []
const on = {
  ...(env as unknown as Record<string, unknown>),
  PUBLIC_BASE_URL: APP,
  SESSION_COOKIE_SECRET: SECRET,
  CF_ACCESS_TEAM_DOMAIN: TEAM,
  CF_ACCESS_AUD: 'aud',
  CF_ACCESS_ACCOUNT_ID: undefined,
  EMAIL_FROM: 'notifications@notify.contact.test',
  EMAIL: { send: async (mail: unknown) => void sent.push(mail) }
} as unknown as Env

const RSA = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }
// One key for the file: the Worker keeps the published ones for an hour.
const pair = crypto.subtle.generateKey(
  { ...RSA, modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]) },
  true,
  ['sign', 'verify']
) as Promise<CryptoKeyPair>
const part = (value: unknown) => b64urlEncode(new TextEncoder().encode(JSON.stringify(value)))

/** What Access sends along for whoever is signed in there. */
async function token(contact?: string, sub = 'access-ann'): Promise<string> {
  const claims = {
    iss: `https://${TEAM}`,
    aud: 'aud',
    sub,
    email: LOGIN,
    exp: Math.floor(Date.now() / 1000) + 300,
    ...(contact ? { custom: { email: contact } } : {})
  }
  const text = `${part({ alg: 'RS256', kid: 'k1' })}.${part(claims)}`
  const signature = await crypto.subtle.sign(
    RSA.name,
    (await pair).privateKey,
    new TextEncoder().encode(text)
  )
  return `${text}.${b64urlEncode(new Uint8Array(signature))}`
}

async function get(path: string, headers: Record<string, string>) {
  const ctx = createExecutionContext()
  const res = await app.request(`${APP}/api${path}`, { headers }, on, ctx)
  await waitOnExecutionContext(ctx)
  expect(res.status).toBe(200)
  return res
}
const account = () =>
  on.DB.prepare('SELECT id, email, contact_email FROM users').first<{
    id: string
    email: string
    contact_email: string | null
  }>()
/** Open the app with a session that started earlier. */
async function open(jwt: string) {
  const { id } = (await account())!
  const session = await signSession({ userId: id, role: 'user', epoch: 0 }, SECRET)
  await get('/me', { cookie: `__Host-ctx_session=${session}`, 'cf-access-jwt-assertion': jwt })
}

beforeEach(async () => {
  sent = []
  await on.DB.batch([on.DB.prepare('DELETE FROM artifacts'), on.DB.prepare('DELETE FROM users')])
  const jwk = await crypto.subtle.exportKey('jwk', (await pair).publicKey)
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json({ keys: [{ ...jwk, kid: 'k1' }] }))
  )
})
afterEach(() => vi.unstubAllGlobals())

it('keeps the address from the sign-in, and the account when it changes', async () => {
  await get('/me', { 'cf-access-jwt-assertion': await token('ann@mail.test') })
  const first = await account()
  expect(first).toMatchObject({ email: LOGIN, contact_email: 'ann@mail.test' })

  await get('/me', { 'cf-access-jwt-assertion': await token('ann@new.test') })
  expect(await account()).toEqual({ ...first, contact_email: 'ann@new.test' })
  // Access can leave the claim out of a large token. That is not a change.
  await get('/me', { 'cf-access-jwt-assertion': await token() })
  expect(await account()).toEqual({ ...first, contact_email: 'ann@new.test' })
})

it('picks it up in a session that is already open, from the same person only', async () => {
  await get('/me', { 'cf-access-jwt-assertion': await token() })
  expect((await account())?.contact_email).toBeNull()
  await open(await token('eve@mail.test', 'access-eve'))
  await open(`${await token('ann@mail.test')}x`)
  expect((await account())?.contact_email).toBeNull()
  await open(await token('ann@mail.test'))
  expect((await account())?.contact_email).toBe('ann@mail.test')
})

it('leaves an address set by the operator when the sign-in only repeats the login', async () => {
  await get('/me', { 'cf-access-jwt-assertion': await token() })
  await on.DB.prepare("UPDATE users SET contact_email = 'ann@set.test'").run()
  await get('/me', { 'cf-access-jwt-assertion': await token(LOGIN) })
  await open(await token(LOGIN.toUpperCase()))
  expect((await account())?.contact_email).toBe('ann@set.test')
})

it('sends email there and shows where it goes, else to the sign-in address', async () => {
  const notify = async () => {
    const { id } = (await account())!
    await on.DB.batch([
      on.DB.prepare('DELETE FROM artifacts'),
      on.DB.prepare(
        `INSERT INTO artifacts (id, slug, title, description, visibility, created_by, created_at, updated_at)
         VALUES ('ce-page', 'ce-page', 'Report', '', 'private', ?1, 0, 0)`
      ).bind(id),
      on.DB.prepare(
        `INSERT INTO notifications (user_id, kind, artifact_id, created_at)
         VALUES (?1, 'share', 'ce-page', unixepoch() - 700)`
      ).bind(id)
    ])
    await sendWaiting(on, id)
    const session = await signSession({ userId: id, role: 'user', epoch: 0 }, SECRET)
    const res = await get('/notifications', { cookie: `__Host-ctx_session=${session}` })
    return ((await res.json()) as Inbox).emailTo
  }
  await get('/me', { 'cf-access-jwt-assertion': await token() })
  expect(await notify()).toBe(LOGIN)
  await open(await token('ann@mail.test'))
  expect(await notify()).toBe('ann@mail.test')
  expect(sent.map((mail) => mail.to)).toEqual([LOGIN, 'ann@mail.test'])
})
