import { createExecutionContext, env } from 'cloudflare:test'
import type { Inbox } from '@ctxlayer/shared'
import { beforeEach, describe, expect, it } from 'vitest'
import { app } from '../../src/app'
import { signSession } from '../../src/auth/session'
import type { Env } from '../../src/env'
import { EMAIL_DELAY_SECONDS } from '../../src/notifications/email'
import { jobsConsumer } from '../../src/queues/jobs-consumer'

/** docs/plan/R-notifications.md, phase 2. */

const APP = 'https://ctx.email.test'
const SECRET = 'notification-email-secret'
const CSRF = 'csrf-email'

let queued: { body: unknown; delay?: number }[] = []
// biome-ignore lint/suspicious/noExplicitAny: what was given to the binding
let sent: any[] = []
let failWith: string | null = null
const on = {
  ...(env as unknown as Record<string, unknown>),
  PUBLIC_BASE_URL: APP,
  ARTIFACT_PUBLIC_URL: 'https://pages.email.test',
  SESSION_COOKIE_SECRET: SECRET,
  EMAIL_FROM: 'notifications@notify.email.test',
  JOBS_QUEUE: {
    send: async (body: unknown, options?: { delaySeconds?: number }) =>
      void queued.push({ body, delay: options?.delaySeconds })
  },
  EMAIL: {
    send: async (mail: unknown) => {
      if (failWith) throw Object.assign(new Error('refused'), { code: failWith })
      sent.push(mail)
      return { messageId: 'm1' }
    }
  }
} as unknown as Env

// `olga` owns the page, `carl` can comment.
type Who = 'olga' | 'carl'
const uid = (who: Who) => `ne-${who}`

async function send(as: Who, method: string, path: string, body?: unknown, e: Env = on) {
  const cookie = await signSession({ userId: uid(as), role: 'user', epoch: 0 }, SECRET)
  return app.request(
    `${APP}/api${path}`,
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
const comment = async (text = 'Secret words', e: Env = on) =>
  expect((await send('carl', 'POST', '/artifacts/ne-page/comments', { text }, e)).status).toBe(201)
const inbox = async (e: Env = on) =>
  (await (await send('olga', 'GET', '/notifications', undefined, e)).json()) as Inbox
/** Make everything that waits this much older. */
const pass = (seconds: number) =>
  on.DB.prepare('UPDATE notifications SET created_at = created_at - ?1').bind(seconds).run()
/** The message for `olga` arrives. Resolves to what became of it. */
async function arrive(): Promise<string> {
  let outcome = ''
  const message = {
    id: 'q1',
    body: { kind: 'notification-email', userId: uid('olga') },
    ack: () => {
      outcome = 'done'
    },
    retry: (o?: { delaySeconds?: number }) => {
      outcome = `again in ${o?.delaySeconds}`
    }
  }
  const batch = { queue: 'x-jobs', messages: [message] } as unknown as MessageBatch
  await jobsConsumer(batch, on, createExecutionContext())
  return outcome
}

beforeEach(async () => {
  queued = []
  sent = []
  failWith = null
  await on.DB.batch([
    on.DB.prepare('DELETE FROM artifacts'),
    on.DB.prepare('DELETE FROM users'),
    ...(['olga', 'carl'] as const).map((who) =>
      on.DB.prepare(
        `INSERT INTO users (id, email, name, idp, idp_sub, role, created_at)
         VALUES (?1, ?2, ?3, 'github', ?1, 'user', 0)`
      ).bind(uid(who), `${who}@ne.test`, `${who} Test`)
    ),
    on.DB.prepare(
      `INSERT INTO artifacts (id, slug, title, description, visibility, created_by, created_at, updated_at)
       VALUES ('ne-page', 'ne-page', 'Report', '', 'private', ?1, 0, 0)`
    ).bind(uid('olga')),
    on.DB.prepare(
      `INSERT INTO artifact_revisions (id, artifact_id, author_id, byte_size, content_hash, created_at, stored_at)
       VALUES ('ne-rev', 'ne-page', ?1, 1, 'x', 0, 1)`
    ).bind(uid('olga')),
    on.DB.prepare(`UPDATE artifacts SET current_rev_id = 'ne-rev' WHERE id = 'ne-page'`)
  ])
  await send('olga', 'PUT', `/artifacts/ne-page/grants/user/${uid('carl')}`, { level: 'comment' })
  queued = []
})

describe('email about unread notifications', () => {
  it('is queued for whoever is told, with the delay', async () => {
    await comment()
    expect(queued).toEqual([
      { body: { kind: 'notification-email', userId: uid('olga') }, delay: EMAIL_DELAY_SECONDS }
    ])
    // Also for a share.
    await send('olga', 'DELETE', `/artifacts/ne-page/grants/user/${uid('carl')}`)
    await send('olga', 'PUT', `/artifacts/ne-page/grants/user/${uid('carl')}`, { level: 'view' })
    expect(queued[1]?.body).toEqual({ kind: 'notification-email', userId: uid('carl') })
  })

  it('has who, what and a link, but not the text of the comment', async () => {
    await comment()
    await pass(600)
    expect(await arrive()).toBe('done')
    const { items } = await inbox()
    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatchObject({
      from: { email: 'notifications@notify.email.test', name: 'ctxlayer' },
      to: 'olga@ne.test',
      subject: 'carl Test commented on your page Report',
      attachments: [{ disposition: 'inline', contentId: 'ctxlayer-mark', type: 'image/png' }]
    })
    expect(sent[0].text).toContain(`${APP}/a/ne-page?thread=${items[0]?.threadId}`)
    expect(sent[0].text).toContain(`${APP}/app/notifications`)
    expect(JSON.stringify(sent[0])).not.toContain('Secret words')
    // An email is not reading it.
    expect((await inbox()).unread).toBe(1)
  })

  it('goes out once, with all that waits, and not again within the delay', async () => {
    await comment()
    await pass(600)
    await comment()
    await arrive()
    expect(sent[0].subject).toBe('2 new notifications')
    await arrive()
    await comment()
    await arrive()
    expect(sent).toHaveLength(1)
    await pass(600)
    await arrive()
    expect(sent).toHaveLength(2)
    expect(sent[1].subject).toBe('carl Test commented on your page Report')
  })

  it('leaves out what was read, is long ago, or may no longer be seen', async () => {
    await comment()
    await pass(600)
    await send('olga', 'PUT', '/notifications/read', { upTo: 1e9 })
    await arrive()
    await comment()
    await pass(25 * 3600)
    await arrive()
    await comment()
    await pass(600)
    await on.DB.prepare('UPDATE artifacts SET created_by = ?1').bind(uid('carl')).run()
    await arrive()
    expect(sent).toEqual([])
  })

  it('is not sent to who turned it off, or whose account is suspended', async () => {
    expect((await inbox()).email).toBe(true)
    expect((await send('olga', 'PUT', '/notifications/email', { on: false })).status).toBe(204)
    expect((await inbox()).email).toBe(false)
    await comment()
    await pass(600)
    await arrive()
    await send('olga', 'PUT', '/notifications/email', { on: true })
    await on.DB.prepare(`UPDATE users SET status = 'suspended' WHERE id = ?1`)
      .bind(uid('olga'))
      .run()
    await arrive()
    expect(sent).toEqual([])
  })

  it('is tried again after a temporary failure only', async () => {
    await comment()
    await pass(600)
    failWith = 'E_DAILY_LIMIT_EXCEEDED'
    expect(await arrive()).toBe('again in 300')
    failWith = null
    expect(await arrive()).toBe('done')
    expect(sent).toHaveLength(1)
    await comment()
    await pass(600)
    failWith = 'E_RECIPIENT_SUPPRESSED'
    expect(await arrive()).toBe('done')
    failWith = null
    await arrive()
    expect(sent).toHaveLength(1)
  })

  it('does not exist without a sender, and a queue that fails breaks nothing', async () => {
    const off = { ...on, EMAIL_FROM: '' } as Env
    await comment('x', off)
    expect(queued).toEqual([])
    expect((await inbox(off)).email).toBeNull()
    const broken = {
      ...on,
      JOBS_QUEUE: { send: async () => Promise.reject(new Error('down')) }
    } as unknown as Env
    await comment('y', broken)
    expect((await inbox()).unread).toBe(2)
  })
})
