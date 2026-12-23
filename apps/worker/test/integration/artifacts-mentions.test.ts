import { createExecutionContext, env } from 'cloudflare:test'
import type {
  ArtifactComments,
  CreateArtifactCommentRequest,
  Inbox,
  SavedArtifactComment
} from '@ctxlayer/shared'
import { beforeEach, describe, expect, it } from 'vitest'
import { app } from '../../src/app'
import { signSession } from '../../src/auth/session'
import { deleteUser } from '../../src/db/queries/users'
import type { Env, McpProps } from '../../src/env'
import { SHARED_BUILTINS } from '../../src/mcp/builtins'

/** Mentions: docs/plan/Q-artifact-comments-and-data.md, phase 5. */

const APP = 'https://ctx.mentions.test'
const SECRET = 'mentions-integration-secret'
const CSRF = 'csrf-mentions'
const on = {
  ...(env as unknown as Record<string, unknown>),
  PUBLIC_BASE_URL: APP,
  ARTIFACT_PUBLIC_URL: 'https://pages.mentions.test',
  SESSION_COOKIE_SECRET: SECRET,
  DOC_REINDEX_QUEUE: { send: async () => {} }
} as unknown as Env

// `carl` can comment, `vic` can view, `nora` has nothing.
type Who = 'olga' | 'carl' | 'vic' | 'nora' | 'admin'
const PEOPLE: Who[] = ['olga', 'carl', 'vic', 'nora', 'admin']
const uid = (who: Who) => `mn-${who}`
const roleOf = (who: Who) => (who === 'admin' ? 'admin' : 'user') as McpProps['role']
let id = ''

const rest = (as: Who, method: string, path: string, body?: unknown) =>
  send(as, method, `/artifacts${path}`, body)
async function send(as: Who, method: string, path: string, body?: unknown): Promise<Response> {
  const cookie = await signSession({ userId: uid(as), role: roleOf(as), epoch: 0 }, SECRET)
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
  const user: McpProps = { userId: uid(as), email: `${as}@mn.test`, role: roleOf(as) }
  const res = await def.run(args, { env: on, user })
  return {
    error: res.isError === true,
    text: res.content.map((c) => c.text).join('\n'),
    // biome-ignore lint/suspicious/noExplicitAny: test-side view of a JSON result
    data: res.structuredContent as any
  }
}

type Saved = SavedArtifactComment & { id: string; threadId: string }
async function post(as: Who, body: CreateArtifactCommentRequest): Promise<Saved> {
  const res = await rest(as, 'POST', `/${id}/comments`, body)
  expect(res.status).toBe(201)
  return (await res.json()) as Saved
}
const edit = async (as: Who, comment: string, text: string, mentions?: string[]) =>
  (await (
    await rest(as, 'PATCH', `/${id}/comments/${comment}`, { text, mentions })
  ).json()) as SavedArtifactComment
const read = async (as: Who) =>
  (await (await rest(as, 'GET', `/${id}/comments`)).json()) as ArtifactComments
const unseen = async (as: Who) => {
  const inbox = (await (await send(as, 'GET', '/notifications')).json()) as Inbox
  return inbox.items.filter((n) => n.kind === 'mention' && !n.read)
}
const see = async (as: Who) =>
  rest(as, 'PUT', `/${id}/comments/read`, { seq: (await read(as)).lastSeq })
const grant = (who: Who, level: string) =>
  rest('olga', 'PUT', `/${id}/grants/user/${uid(who)}`, { level })

beforeEach(async () => {
  await on.DB.batch([
    on.DB.prepare('DELETE FROM artifacts'),
    on.DB.prepare('DELETE FROM users'),
    ...PEOPLE.map((who) =>
      on.DB.prepare(
        `INSERT INTO users (id, email, name, idp, idp_sub, role, created_at)
         VALUES (?1, ?2, ?3, 'github', ?1, ?4, 0)`
      ).bind(uid(who), `${who}@mn.test`, who === 'nora' ? null : `${who} Test`, roleOf(who))
    )
  ])
  const page = { title: 'Report', description: 'Numbers', html: '<p>v1' }
  id = (await tool('publish_artifact', 'olga', page)).data.id
  await grant('carl', 'comment')
  await grant('vic', 'view')
})

describe('mentions', () => {
  it('reach the person until they have seen the comments', async () => {
    const saved = await post('olga', { text: 'Ask @carl Test', mentions: [uid('carl')] })
    expect(saved.cannotRead).toEqual([])
    expect(await unseen('carl')).toMatchObject([
      { artifactId: id, title: 'Report', threadId: saved.id, actor: { id: uid('olga') } }
    ])
    expect(await unseen('olga')).toEqual([])
    const seenBy = async (who: Who) => (await read(who)).threads[0]
    expect(await seenBy('carl')).toMatchObject({ mentions: ['carl Test'], mentionsMe: true })
    expect(await seenBy('olga')).toMatchObject({ mentions: ['carl Test'], mentionsMe: false })
    expect((await read('carl')).newMentions).toBe(1)
    await see('carl')
    expect((await read('carl')).newMentions).toBe(0)
    expect(await unseen('carl')).toEqual([])
  })

  it('point to the thread when they are in a reply', async () => {
    const thread = await post('carl', { text: 'Why?' })
    await post('carl', {
      text: '@olga Test see this',
      threadId: thread.id,
      mentions: [uid('olga')]
    })
    expect((await unseen('olga'))[0]?.threadId).toBe(thread.id)
  })

  it('count only when the text names the person', async () => {
    await post('olga', { text: 'Nothing here', mentions: [uid('carl'), 'no-such-user'] })
    await post('olga', { text: 'Hello @carl Test' })
    expect(await unseen('carl')).toEqual([])
  })

  it('give comment access to whoever has less, whoever wrote the comment', async () => {
    const text = '@vic Test and @nora and @admin Test and @olga Test'
    const mentions = [uid('vic'), uid('nora'), uid('admin'), uid('olga')]
    const saved = await post('carl', { text, mentions })
    expect(saved.added.map((p) => p.id).sort()).toEqual([uid('admin'), uid('nora'), uid('vic')])
    expect(saved.cannotRead).toEqual([])
    for (const who of ['vic', 'nora', 'admin'] as const) {
      expect(await unseen(who), who).toHaveLength(1)
      const page = (await (await rest(who, 'GET', `/${id}`)).json()) as { level: string }
      expect(page.level, who).toBe('comment')
    }
    const { results } = await on.DB.prepare(
      `SELECT actor_id, json_extract(meta, '$.level') AS level FROM audit_log
       WHERE target = ?1 AND action = 'artifact.grant' AND actor_id = ?2`
    )
      .bind(id, uid('carl'))
      .all()
    expect(results).toHaveLength(3)
  })

  it('leave a higher level alone, and give nothing to a name that is not in the text', async () => {
    await grant('vic', 'edit')
    const saved = await post('olga', { text: '@vic Test', mentions: [uid('vic'), uid('nora')] })
    expect(saved.added).toEqual([])
    expect((await rest('vic', 'GET', `/${id}/versions`)).status).toBe(200)
    expect((await rest('nora', 'GET', `/${id}`)).status).toBe(404)
  })

  it('do not give back access that the owner took away, until they are mentioned anew', async () => {
    const { id: comment } = await post('carl', { text: '@nora', mentions: [uid('nora')] })
    await rest('olga', 'DELETE', `/${id}/grants/user/${uid('nora')}`)
    expect(await unseen('nora')).toEqual([])
    const again = await edit('carl', comment, '@nora, please', [uid('nora')])
    expect([again.added, again.cannotRead.map((p) => p.id)]).toEqual([[], [uid('nora')]])
    expect((await rest('nora', 'GET', `/${id}`)).status).toBe(404)
    expect((await post('carl', { text: '@nora', mentions: [uid('nora')] })).added).toHaveLength(1)
  })

  it('give nothing to an account that is not active, and say so', async () => {
    await on.DB.prepare(`UPDATE users SET status = 'suspended' WHERE id = ?1`)
      .bind(uid('nora'))
      .run()
    const saved = await post('olga', { text: '@nora', mentions: [uid('nora')] })
    expect([saved.added, saved.cannotRead.map((p) => p.id)]).toEqual([[], [uid('nora')]])
  })

  it('follow an edit: a new one is new, one that stays stays seen, others go', async () => {
    const { id: comment } = await post('olga', { text: '@carl Test', mentions: [uid('carl')] })
    await see('carl')
    await edit('olga', comment, '@carl Test, once more')
    expect(await unseen('carl')).toEqual([])
    expect((await read('carl')).threads[0]?.mentionsMe).toBe(true)

    await edit('olga', comment, 'Nobody')
    expect((await read('carl')).threads[0]?.mentions).toEqual([])
    await edit('olga', comment, 'Yes, @carl Test', [uid('carl')])
    expect(await unseen('carl')).toHaveLength(1)
    // Not a new comment, and still found and seen.
    await see('carl')
    expect(await unseen('carl')).toEqual([])
    expect((await edit('olga', comment, '@vic Test', [uid('vic')])).added).toHaveLength(1)
  })

  it('keep the name that is in the text when the person is renamed', async () => {
    const { id: comment } = await post('olga', { text: '@carl Test', mentions: [uid('carl')] })
    await on.DB.prepare(`UPDATE users SET name = 'Karl New' WHERE id = ?1`).bind(uid('carl')).run()
    await edit('olga', comment, 'Hi @carl Test')
    expect((await read('carl')).threads[0]).toMatchObject({
      mentions: ['carl Test'],
      mentionsMe: true
    })
  })

  it('go with the comment, the page and the account', async () => {
    const left = async () =>
      (await on.DB.prepare('SELECT COUNT(*) AS n FROM artifact_comment_mentions').first<{
        n: number
      }>())!.n
    const mention = { text: '@carl Test', mentions: [uid('carl')] }
    const answered = await post('olga', mention)
    await post('carl', { text: 'ok', threadId: answered.id })
    await rest('olga', 'DELETE', `/${id}/comments/${answered.id}`)
    expect(await left()).toBe(0)

    await post('olga', mention)
    await deleteUser(on, uid('carl'), uid('admin'))
    expect(await left()).toBe(0)

    await post('olga', { text: '@admin Test', mentions: [uid('admin')] })
    await rest('olga', 'DELETE', `/${id}`)
    expect(await unseen('admin')).toEqual([])
  })

  it('refuse too many people', async () => {
    const mentions = Array.from({ length: 21 }, (_, i) => `u${i}`)
    const res = await rest('olga', 'POST', `/${id}/comments`, { text: 'x', mentions })
    expect(res.status).toBe(400)
  })
})

describe('mentions by an agent', () => {
  const comment = (as: Who, text: string, ...mentions: string[]) =>
    tool('comment_on_artifact', as, { artifact: id, text, mentions })

  it('name people as the text does', async () => {
    const res = await comment('olga', '@carl Test and @vic Test', 'Carl test', 'vic@mn.test')
    expect(res.error).toBe(false)
    expect(res.data.given_comment_access).toEqual(['vic Test'])
    expect(res.data.mentioned_without_access).toBeUndefined()
    const listed = (await tool('list_artifacts', 'carl', {})).data.user_is_mentioned
    expect(listed).toMatchObject([{ title: 'Report', by: 'olga Test' }])
    const { threads } = (await tool('list_artifact_comments', 'carl', { artifact: id })).data
    expect(threads[0].mentions_this_user).toBe(true)
    // Reading through an agent does not mark it as seen.
    expect(await unseen('carl')).toHaveLength(1)
  })

  it('post nothing when a name is wrong or not in the text', async () => {
    for (const res of [
      await comment('olga', '@Zed', 'Zed'),
      await comment('olga', '@carl', 'carl'),
      await comment('olga', 'Hello', 'carl Test')
    ]) {
      expect(res.text).toContain('Nothing was posted')
    }
    expect((await read('olga')).threads).toEqual([])
  })
})
