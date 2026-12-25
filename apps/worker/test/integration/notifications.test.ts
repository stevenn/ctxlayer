import { createExecutionContext, env } from 'cloudflare:test'
import type { ArtifactComments, CreateArtifactCommentRequest, Inbox } from '@ctxlayer/shared'
import { beforeEach, describe, expect, it } from 'vitest'
import { app } from '../../src/app'
import { signSession } from '../../src/auth/session'
import { pruneNotifications } from '../../src/db/queries/notifications'
import { deleteUser } from '../../src/db/queries/users'
import type { Env, McpProps } from '../../src/env'
import { SHARED_BUILTINS } from '../../src/mcp/builtins'

/** docs/plan/R-notifications.md, phase 1. */

const APP = 'https://ctx.notify.test'
const SECRET = 'notifications-integration-secret'
const CSRF = 'csrf-notify'
const on = {
  ...(env as unknown as Record<string, unknown>),
  PUBLIC_BASE_URL: APP,
  ARTIFACT_PUBLIC_URL: 'https://pages.notify.test',
  SESSION_COOKIE_SECRET: SECRET,
  DOC_REINDEX_QUEUE: { send: async () => {} }
} as unknown as Env

// `olga` owns the page, `carl` and `dora` can comment, `nora` has nothing.
type Who = 'olga' | 'carl' | 'dora' | 'nora'
const PEOPLE: Who[] = ['olga', 'carl', 'dora', 'nora']
const uid = (who: Who) => `nt-${who}`
let id = ''

async function send(as: Who, method: string, path: string, body?: unknown): Promise<Response> {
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
    on,
    createExecutionContext()
  )
}
async function tool(name: string, as: Who, args: unknown) {
  const def = SHARED_BUILTINS.find((t) => t.name === name)
  if (!def) throw new Error(name)
  const user: McpProps = { userId: uid(as), email: `${as}@nt.test`, role: 'user' }
  // biome-ignore lint/suspicious/noExplicitAny: test-side view of a JSON result
  return (await def.run(args, { env: on, user })).structuredContent as any
}
async function post(as: Who, body: CreateArtifactCommentRequest): Promise<string> {
  const res = await send(as, 'POST', `/artifacts/${id}/comments`, body)
  expect(res.status).toBe(201)
  return ((await res.json()) as { id: string }).id
}
const inbox = async (as: Who) => (await (await send(as, 'GET', '/notifications')).json()) as Inbox
/** What is unread, newest first. */
const kinds = async (as: Who) => (await inbox(as)).items.filter((n) => !n.read).map((n) => n.kind)
const grant = (who: Who, level: string) =>
  send('olga', 'PUT', `/artifacts/${id}/grants/user/${uid(who)}`, { level })
const revoke = (who: Who) => send('olga', 'DELETE', `/artifacts/${id}/grants/user/${uid(who)}`)
const markRead = (as: Who, body: unknown) => send(as, 'PUT', '/notifications/read', body)
const seeComments = async (as: Who) => {
  const { lastSeq } = (await (
    await send(as, 'GET', `/artifacts/${id}/comments`)
  ).json()) as ArtifactComments
  await send(as, 'PUT', `/artifacts/${id}/comments/read`, { seq: lastSeq })
}

beforeEach(async () => {
  await on.DB.batch([
    on.DB.prepare('DELETE FROM artifacts'),
    on.DB.prepare('DELETE FROM users'),
    ...PEOPLE.map((who) =>
      on.DB.prepare(
        `INSERT INTO users (id, email, name, idp, idp_sub, role, created_at)
         VALUES (?1, ?2, ?3, 'github', ?1, 'user', 0)`
      ).bind(uid(who), `${who}@nt.test`, `${who} Test`)
    )
  ])
  const page = { title: 'Report', description: 'Numbers', html: '<p>v1' }
  id = (await tool('publish_artifact', 'olga', page)).id
  await grant('carl', 'comment')
  await grant('dora', 'comment')
  await on.DB.prepare('DELETE FROM notifications').run()
})

describe('who is notified', () => {
  it('the owner of a new comment, and nobody else', async () => {
    const thread = await post('carl', { text: 'Why?' })
    expect((await inbox('olga')).items).toMatchObject([
      {
        kind: 'comment',
        artifactId: id,
        title: 'Report',
        threadId: thread,
        actor: { id: uid('carl'), name: 'carl Test' },
        read: false
      }
    ])
    expect(await kinds('carl')).toEqual([])
    expect(await kinds('dora')).toEqual([])
  })

  it('whoever is in the thread, of a reply', async () => {
    const thread = await post('carl', { text: 'Why?' })
    await post('dora', { text: 'Indeed', threadId: thread })
    expect(await kinds('carl')).toEqual(['reply'])
    await post('olga', { text: 'Because', threadId: thread })
    expect(await kinds('carl')).toEqual(['reply', 'reply'])
    expect(await kinds('dora')).toEqual(['reply'])
    // In the thread now, so a reply to them and no longer just a comment.
    await post('carl', { text: 'Ok', threadId: thread })
    expect(await kinds('olga')).toEqual(['reply', 'comment', 'comment'])
    expect((await inbox('dora')).items.every((n) => n.threadId === thread)).toBe(true)
  })

  it('once per comment, and a mention comes first', async () => {
    const thread = await post('olga', { text: 'Start' })
    await post('carl', { text: '@olga Test, look', threadId: thread, mentions: [uid('olga')] })
    expect(await kinds('olga')).toEqual(['mention'])
  })

  it('not oneself, also when an agent posts it', async () => {
    await post('olga', { text: 'Note to self @olga Test', mentions: [uid('olga')] })
    await tool('comment_on_artifact', 'olga', { artifact: id, text: 'From my agent' })
    expect((await inbox('olga')).items).toEqual([])
    await tool('comment_on_artifact', 'carl', { artifact: id, text: 'From theirs' })
    expect(await kinds('olga')).toEqual(['comment'])
  })

  it('a person the page is shared with by name, not again for another level', async () => {
    await grant('nora', 'view')
    expect((await inbox('nora')).items).toMatchObject([
      { kind: 'share', threadId: null, actor: { id: uid('olga') } }
    ])
    await markRead('nora', { openedArtifact: id })
    await grant('nora', 'edit')
    expect(await kinds('nora')).toEqual([])
    await revoke('nora')
    await grant('nora', 'view')
    expect(await kinds('nora')).toEqual(['share'])
    expect((await inbox('nora')).items).toHaveLength(1)
  })

  it('of the mention only, when that gave them access', async () => {
    await post('carl', { text: '@nora Test', mentions: [uid('nora')] })
    expect(await kinds('nora')).toEqual(['mention'])
  })

  it('someone who is mentioned by an edit, although they saw the comment', async () => {
    const thread = await post('carl', { text: 'Why?' })
    await seeComments('olga')
    expect(await kinds('olga')).toEqual([])
    await send('carl', 'PATCH', `/artifacts/${id}/comments/${thread}`, {
      text: 'Why, @olga Test?',
      mentions: [uid('olga')]
    })
    expect(await kinds('olga')).toEqual(['mention'])
    expect((await inbox('olga')).items).toHaveLength(1)
  })
})

describe('the inbox', () => {
  it('is read with the comments, or up to a point', async () => {
    await post('carl', { text: 'One' })
    await post('carl', { text: 'Two' })
    const { items, unread } = await inbox('olga')
    expect(unread).toBe(2)
    expect((await markRead('olga', { upTo: items[1]?.id })).status).toBe(204)
    expect((await inbox('olga')).items.map((n) => n.read)).toEqual([false, true])
    await seeComments('olga')
    expect((await inbox('olga')).unread).toBe(0)
  })

  it('is read one at a time, whatever their order', async () => {
    await post('carl', { text: 'One' })
    await post('carl', { text: 'Two' })
    const [newest] = (await inbox('olga')).items
    expect((await markRead('olga', { id: newest?.id })).status).toBe(204)
    expect((await inbox('olga')).items.map((n) => n.read)).toEqual([true, false])
  })

  it('is only changed by its owner, and refuses nonsense', async () => {
    await post('carl', { text: 'One' })
    await markRead('dora', { upTo: 1e9 })
    await markRead('dora', { id: (await inbox('olga')).items[0]?.id })
    expect((await inbox('olga')).unread).toBe(1)
    for (const body of [{}, { upTo: -1 }, { id: -1 }, { id: 1, upTo: 1 }, { upTo: 1, openedArtifact: id }]) {
      expect((await markRead('olga', body)).status).toBe(400)
    }
  })

  it('loses one that its owner dismisses, and only its owner can', async () => {
    await post('carl', { text: 'One' })
    await post('carl', { text: 'Two' })
    const [newest, oldest] = (await inbox('olga')).items
    const dismiss = (as: Who, which: unknown) => send(as, 'DELETE', `/notifications/${which}`)
    await dismiss('dora', newest?.id)
    expect((await inbox('olga')).unread).toBe(2)
    expect((await dismiss('olga', newest?.id)).status).toBe(204)
    expect((await inbox('olga')).items.map((n) => n.id)).toEqual([oldest?.id])
    expect((await dismiss('olga', 'x')).status).toBe(404)
  })

  it('hides what someone may no longer see', async () => {
    const thread = await post('carl', { text: 'Why?' })
    await post('dora', { text: 'Indeed', threadId: thread })
    await revoke('carl')
    expect(await inbox('carl')).toEqual({ unread: 0, items: [], email: null, emailTo: null })
    // The page again, but not its comments.
    await grant('carl', 'view')
    expect(await kinds('carl')).toEqual(['share'])
    await grant('carl', 'comment')
    expect(await kinds('carl')).toEqual(['share', 'reply'])
  })

  it('loses what is about a deleted comment, page or account', async () => {
    const thread = await post('carl', { text: 'Why?' })
    await post('dora', { text: 'Indeed', threadId: thread })
    expect(await kinds('olga')).toEqual(['comment', 'comment'])
    // Its thread stays, because it was answered.
    await send('carl', 'DELETE', `/artifacts/${id}/comments/${thread}`)
    expect(await kinds('olga')).toEqual(['comment'])
    await deleteUser(on, uid('dora'), uid('olga'))
    expect((await inbox('olga')).items).toMatchObject([{ kind: 'comment', actor: null }])
    await send('olga', 'DELETE', `/artifacts/${id}`)
    expect((await inbox('olga')).items).toEqual([])
  })

  it('drops what was read long ago, and nothing that is unread', async () => {
    await post('carl', { text: 'One' })
    await seeComments('olga')
    await post('carl', { text: 'Two' })
    await on.DB.prepare('UPDATE notifications SET created_at = 1, read_at = read_at - 100').run()
    expect(await pruneNotifications(on, 200)).toBe(0)
    expect(await pruneNotifications(on, 50)).toBe(1)
    expect(await kinds('olga')).toEqual(['comment'])
  })
})
