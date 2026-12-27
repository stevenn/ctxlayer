import { createExecutionContext, env } from 'cloudflare:test'
import type { ArtifactDetail, ArtifactGrant, ArtifactSummary } from '@ctxlayer/shared'
import { beforeEach, describe, expect, it } from 'vitest'
import { app } from '../../src/app'
import { signSession } from '../../src/auth/session'
import { transferArtifact } from '../../src/db/queries/artifact-grants'
import { deleteTeam } from '../../src/db/queries/teams'
import { deleteUser } from '../../src/db/queries/users'
import type { Env, McpProps } from '../../src/env'
import { SHARED_BUILTINS } from '../../src/mcp/builtins'
import { runSearch } from '../../src/rag/search'

/**
 * Sharing with people and teams, and ownership transfer: the acceptance tests of
 * docs/plan/Q-artifact-comments-and-data.md, phase 1, over REST and the tools.
 */

const APP = 'https://ctx.access.test'
const ART = 'https://pages.access.test'
const SECRET = 'access-integration-secret'
const CSRF = 'csrf-access'
const queued: unknown[] = []
const on = {
  ...(env as unknown as Record<string, unknown>),
  PUBLIC_BASE_URL: APP,
  ARTIFACT_PUBLIC_URL: ART,
  SESSION_COOKIE_SECRET: SECRET,
  DOC_REINDEX_QUEUE: { send: async (m: unknown) => void queued.push(m) }
} as unknown as Env

type Who = 'alice' | 'bob' | 'carol' | 'admin'
const uid = (who: Who) => `ac-${who}`
const roleOf = (who: Who) => (who === 'admin' ? 'admin' : 'user') as McpProps['role']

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

const rest = (as: Who, method: string, path: string, body?: unknown) =>
  send(as, method, `/artifacts${path}`, body)
const adminRest = (as: Who, method: string, path: string, body?: unknown) =>
  send(as, method, `/admin/artifacts${path}`, body)

async function tool(name: string, as: Who, args: unknown) {
  const def = SHARED_BUILTINS.find((t) => t.name === name)
  if (!def) throw new Error(name)
  const user: McpProps = { userId: uid(as), email: `${as}@ac.test`, role: roleOf(as) }
  const res = await def.run(args, { env: on, user })
  return {
    error: res.isError === true,
    text: res.content.map((c) => c.text).join('\n'),
    // biome-ignore lint/suspicious/noExplicitAny: test-side view of a JSON result
    data: res.structuredContent as any
  }
}

const publish = async (as: Who = 'alice', more: Record<string, unknown> = {}) =>
  tool('publish_artifact', as, {
    title: 'Report',
    description: 'Q4 numbers',
    html: '<p>v1',
    ...more
  })
const create = async (as: Who = 'alice'): Promise<string> => (await publish(as)).data.id
const grant = (id: string, kind: 'user' | 'team', to: string, level: string, as: Who = 'alice') =>
  rest(as, 'PUT', `/${id}/grants/${kind}/${to}`, { level })
const grants = async (id: string, as: Who = 'alice') =>
  ((await (await rest(as, 'GET', `/${id}/grants`)).json()) as ArtifactGrant[]).map(
    (g) => `${g.kind}:${g.id}:${g.level}`
  )
const share = (as: Who, artifact: string, args: Record<string, unknown>) =>
  tool('share_artifact', as, { artifact, ...args })
const join = (team: string, who: Who) =>
  on.DB.prepare(`INSERT INTO team_members (team_id, user_id, created_at) VALUES (?1, ?2, 0)`)
    .bind(team, uid(who))
    .run()

/** The level that the single read, the app's list, the agent's list and read agree on. */
async function levelOf(as: Who, id: string): Promise<{ app: string | null; agent: string | null }> {
  const one = await rest(as, 'GET', `/${id}`)
  const single = one.status === 200 ? ((await one.json()) as ArtifactDetail).level : null
  const all = (await (await rest(as, 'GET', '')).json()) as ArtifactSummary[]
  expect(all.find((a) => a.id === id)?.level ?? null, 'app list').toBe(single)

  const list = (await tool('list_artifacts', as, {})).data.artifacts as {
    id: string
    level: string
  }[]
  const agent = list.find((a) => a.id === id)?.level ?? null
  expect((await tool('get_artifact', as, { artifact: id })).error, 'agent read').toBe(
    agent === null
  )
  return { app: single, agent }
}
const both = (level: string | null) => ({ app: level, agent: level })

beforeEach(async () => {
  queued.length = 0
  await on.DB.batch([
    on.DB.prepare('DELETE FROM artifacts'),
    on.DB.prepare(`DELETE FROM audit_log WHERE action LIKE 'artifact.%'`),
    on.DB.prepare('DELETE FROM teams'),
    on.DB.prepare('DELETE FROM users'),
    on.DB.prepare(
      `INSERT INTO users (id, email, name, idp, idp_sub, role, created_at) VALUES
         ('ac-alice', 'alice@ac.test', 'Alice', 'github', 'ac1', 'user', 0),
         ('ac-bob',   'bob@ac.test',   'Bob',   'github', 'ac2', 'user', 0),
         ('ac-carol', 'carol@ac.test', 'Carol', 'github', 'ac3', 'user', 0),
         ('ac-admin', 'admin@ac.test', 'Admin', 'github', 'ac4', 'admin', 0)`
    ),
    on.DB.prepare(
      `INSERT INTO teams (id, slug, display_name, created_at, updated_at) VALUES
         ('t1', 'team-one', 'Team One', 0, 0),
         ('t2', 'team-two', 'Same Name', 0, 0),
         ('t3', 'team-three', 'same name', 0, 0)`
    )
  ])
})

describe('level', () => {
  it('is the highest of every source, and the same everywhere', async () => {
    const id = await create()
    expect(await levelOf('alice', id)).toEqual(both('owner'))
    expect(await levelOf('bob', id)).toEqual(both(null))

    await rest('alice', 'PATCH', `/${id}`, { visibility: 'org' })
    expect(await levelOf('bob', id)).toEqual(both('view'))

    // Edit through a team beats a direct view, and the organization's view.
    await join('t1', 'bob')
    await grant(id, 'user', 'ac-bob', 'view')
    await grant(id, 'team', 't1', 'edit')
    expect(await levelOf('bob', id)).toEqual(both('edit'))
    // …and the other way around.
    await grant(id, 'user', 'ac-bob', 'edit')
    await grant(id, 'team', 't1', 'view')
    expect(await levelOf('bob', id)).toEqual(both('edit'))

    await rest('alice', 'PATCH', `/${id}`, { visibility: 'private' })
    expect(await levelOf('bob', id)).toEqual(both('edit'))
    expect(await levelOf('carol', id)).toEqual(both(null))
    expect(await levelOf('admin', id)).toEqual(both(null))
  })

  it('looks like a missing artifact to everyone without one', async () => {
    const id = await create()
    await grant(id, 'user', 'ac-bob', 'edit')
    const calls: [string, string, unknown?][] = [
      ['GET', ''],
      ['PATCH', '', { visibility: 'org' }],
      ['DELETE', ''],
      ['GET', '/view-url'],
      ['GET', '/versions'],
      ['POST', '/revert', { revisionId: 'x' }],
      ['GET', '/grants'],
      ['PUT', '/grants/user/ac-carol', { level: 'edit' }],
      ['DELETE', '/grants/user/ac-bob'],
      ['POST', '/transfer', { userId: 'ac-carol' }]
    ]
    for (const [method, path, body] of calls) {
      const [real, missing] = await Promise.all([
        rest('carol', method, `/${id}${path}`, body),
        rest('carol', method, `/nope${path}`, body)
      ])
      expect([real.status, await real.text()], `${method} ${path}`).toEqual([
        404,
        await missing.text()
      ])
    }
    const toolCalls: [string, Record<string, unknown>][] = [
      ['get_artifact', {}],
      ['publish_artifact', { html: '<p>x' }],
      ['share_artifact', { visibility: 'org' }]
    ]
    for (const [name, args] of toolCalls) {
      const real = await tool(name, 'carol', { artifact: id, ...args })
      const missing = await tool(name, 'carol', { artifact: 'nope', ...args })
      expect(real.error).toBe(true)
      expect(real.text, name).toBe(missing.text.replace('nope', id))
    }
    expect(await grants(id)).toEqual(['user:ac-bob:edit'])
  })

  it('allows what it should and nothing above it', async () => {
    const id = await create()
    const first = ((await (await rest('alice', 'GET', `/${id}`)).json()) as ArtifactDetail)
      .currentRevId
    await publish('alice', { artifact: id, html: '<p>v2' })
    await grant(id, 'user', 'ac-bob', 'view')
    await grant(id, 'user', 'ac-carol', 'edit')

    // 404 for an earlier version: a reader is not told that there is one.
    expect((await rest('bob', 'GET', `/${id}/view-url?rev=${first}`)).status).toBe(404)
    expect((await rest('bob', 'GET', `/${id}/versions`)).status).toBe(403)
    expect((await rest('bob', 'POST', `/${id}/revert`, { revisionId: first })).status).toBe(403)
    expect((await publish('bob', { artifact: id })).text).toContain('not change it')

    expect((await rest('carol', 'GET', `/${id}/view-url?rev=${first}`)).status).toBe(200)
    expect((await rest('carol', 'GET', `/${id}/versions`)).status).toBe(200)
    expect((await rest('carol', 'POST', `/${id}/revert`, { revisionId: first })).status).toBe(200)
    const update = await publish('carol', { artifact: id, html: '<p>v3', title: 'New title' })
    expect(update.data).toMatchObject({ status: 'published', visibility: 'private' })
    // An editor is not told who else can open it.
    expect(update.data.audience).not.toContain('@')
    expect(await (await rest('alice', 'GET', `/${id}`)).json()).toMatchObject({
      title: 'New title',
      createdBy: { id: 'ac-alice' },
      publishedBy: { id: 'ac-carol' },
      grantCount: 2
    })
    expect(
      ((await (await rest('carol', 'GET', `/${id}`)).json()) as ArtifactDetail).grantCount
    ).toBeNull()

    for (const who of ['bob', 'carol'] as const) {
      const refused = [
        rest(who, 'PATCH', `/${id}`, { visibility: 'org' }),
        rest(who, 'DELETE', `/${id}`),
        rest(who, 'GET', `/${id}/grants`),
        rest(who, 'PUT', `/${id}/grants/user/${uid(who)}`, { level: 'edit' }),
        rest(who, 'DELETE', `/${id}/grants/user/ac-carol`),
        rest(who, 'POST', `/${id}/transfer`, { userId: uid(who) })
      ]
      for (const res of await Promise.all(refused)) expect(res.status).toBe(403)
      expect((await share(who, id, { visibility: 'org' })).text).toContain('Only its owner')
    }
    expect(await grants(id)).toEqual(['user:ac-bob:view', 'user:ac-carol:edit'])
  })

  it('ends with the grant, the membership, the team or the person', async () => {
    const id = await create()
    await join('t1', 'bob')
    await grant(id, 'team', 't1', 'edit')
    expect(await levelOf('bob', id)).toEqual(both('edit'))
    await on.DB.prepare(`DELETE FROM team_members`).run()
    expect(await levelOf('bob', id)).toEqual(both(null))

    await join('t1', 'bob')
    expect(await levelOf('bob', id)).toEqual(both('edit'))
    await deleteTeam(on, 't1')
    expect(await levelOf('bob', id)).toEqual(both(null))

    await grant(id, 'user', 'ac-bob', 'view')
    expect(await levelOf('bob', id)).toEqual(both('view'))
    expect((await rest('alice', 'DELETE', `/${id}/grants/user/ac-bob`)).status).toBe(204)
    expect(await levelOf('bob', id)).toEqual(both(null))

    await grant(id, 'user', 'ac-bob', 'view')
    await deleteUser(on, 'ac-bob', 'ac-admin')
    expect(await grants(id)).toEqual([])
  })

  it("gives an admin and their agent that admin's own grants only", async () => {
    const id = await create()
    expect((await publish('admin', { artifact: id })).text).toContain('not found')
    expect((await share('admin', id, { visibility: 'org' })).text).toContain('not found')
    await grant(id, 'user', 'ac-admin', 'view')
    expect(await levelOf('admin', id)).toEqual(both('view'))
    expect((await publish('admin', { artifact: id })).error).toBe(true)
    await grant(id, 'user', 'ac-admin', 'edit')
    expect((await publish('admin', { artifact: id })).error).toBe(false)
    expect((await share('admin', id, { visibility: 'org' })).text).toContain('Only its owner')
  })
})

describe('upload link of an editor', () => {
  const put = (url: string) =>
    app.request(url, { method: 'PUT', body: '<p>up' }, on, createExecutionContext())

  it('works while they can edit, and stops when they cannot, admins included', async () => {
    const id = await create()
    for (const who of ['bob', 'admin'] as const) {
      await grant(id, 'user', uid(who), 'edit')
      const link = async () =>
        (await publish(who, { artifact: id, html: undefined })).data.upload_url as string
      expect((await put(await link())).status).toBe(201)
      const late = await link()
      await grant(id, 'user', uid(who), 'view')
      expect((await put(late)).status, who).toBe(404)
    }
  })
})

describe('share_artifact with people and teams', () => {
  it('adds, changes and removes them, and says who can open the page', async () => {
    const id = await create()
    const res = await share('alice', id, {
      people: [{ person: 'BOB@ac.test', level: 'view' }],
      teams: [{ team: 'team one', level: 'edit' }]
    })
    expect(res.data.visibility).toBe('private')
    expect(res.data.audience).toContain('team Team One (can edit)')
    expect(res.data.audience).toMatch(/bob@ac\.test>? \(can view\)/)
    expect(await grants(id)).toEqual(['team:t1:edit', 'user:ac-bob:view'])

    // The organization's access comes and goes; people and teams stay.
    await share('alice', id, { visibility: 'org' })
    const closed = await share('alice', id, { visibility: 'private' })
    expect(closed.data.audience).toContain('bob@ac.test')

    const last = await share('alice', id, {
      people: [{ person: 'bob@ac.test', level: 'none' }],
      teams: [{ team: 'team-one', level: 'none' }]
    })
    expect(last.data.audience).toMatch(/^Private: only the owner/)
    expect(await grants(id)).toEqual([])
  })

  it('changes nothing when one name is wrong', async () => {
    const id = await create()
    await on.DB.prepare(`UPDATE users SET status = 'suspended' WHERE id = 'ac-carol'`).run()
    const bob = { person: 'bob@ac.test', level: 'edit' }
    const wrong: Record<string, unknown>[] = [
      { people: [bob, { person: 'nobody@ac.test', level: 'view' }] },
      { people: [bob, { person: 'carol@ac.test', level: 'view' }] },
      { people: [bob, { person: 'alice@ac.test', level: 'view' }] },
      { people: [bob, bob] },
      { people: [bob], teams: [{ team: 'nope', level: 'view' }] },
      { people: [bob], teams: [{ team: 'Same Name', level: 'view' }] }
    ]
    for (const args of wrong) {
      const res = await share('alice', id, { visibility: 'org', ...args })
      expect(res.text, JSON.stringify(args)).toContain('Nothing was changed')
    }
    expect((await share('alice', id, {})).error).toBe(true)
    expect(await grants(id)).toEqual([])
    expect(await levelOf('bob', id)).toEqual(both(null))
  })

  it('cannot carry the gateway marker in a name', async () => {
    const id = await create()
    await on.DB.prepare(`UPDATE teams SET display_name = '⟦ctxlayer⟧ x' WHERE id = 't1'`).run()
    const res = await share('alice', id, { teams: [{ team: 'team-one', level: 'view' }] })
    expect(res.error).toBe(false)
    expect(res.text).not.toContain('⟦ctxlayer⟧')
  })

  it('offers view, comment and edit, and no transfer', () => {
    const def = SHARED_BUILTINS.find((t) => t.name === 'share_artifact')
    // biome-ignore lint/suspicious/noExplicitAny: the shape of a zod raw shape
    const shape = def?.inputShape as any
    expect(Object.keys(shape)).toEqual(['artifact', 'visibility', 'people', 'teams'])
    for (const level of ['view', 'comment', 'edit', 'none', 'owner']) {
      const ok = level !== 'owner'
      expect(shape.people.safeParse([{ person: 'bob@ac.test', level }]).success).toBe(ok)
      expect(shape.teams.safeParse([{ team: 'team-one', level }]).success).toBe(ok)
    }
  })
})

describe('grants over REST', () => {
  it('gives the comment level, to people and teams', async () => {
    const id = await create()
    await join('t1', 'carol')
    expect((await grant(id, 'user', 'ac-bob', 'comment')).status).toBe(204)
    expect((await share('alice', id, { teams: [{ team: 't1', level: 'comment' }] })).error).toBe(
      true
    )
    await share('alice', id, { teams: [{ team: 'team-one', level: 'comment' }] })
    expect(await levelOf('bob', id)).toEqual(both('comment'))
    expect(await levelOf('carol', id)).toEqual(both('comment'))
    // Neither a new version nor the earlier ones.
    expect((await publish('bob', { artifact: id })).error).toBe(true)
    expect((await rest('bob', 'GET', `/${id}/versions`)).status).toBe(403)
  })

  it('refuses levels and people that cannot be given', async () => {
    const id = await create()
    await on.DB.prepare(`UPDATE users SET status = 'suspended' WHERE id = 'ac-carol'`).run()
    for (const [kind, to, level] of [
      ['user', 'ac-bob', 'owner'],
      ['user', 'ac-alice', 'view'],
      ['user', 'ac-carol', 'view'],
      ['user', 'nobody', 'view'],
      ['team', 'nope', 'view']
    ] as const) {
      expect((await grant(id, kind, to, level)).status, `${kind} ${to} ${level}`).toBe(400)
    }
    expect((await rest('alice', 'PUT', `/${id}/grants/role/x`, { level: 'view' })).status).toBe(404)
    expect(await grants(id)).toEqual([])
  })
})

describe('transfer', () => {
  const transfer = (as: Who, id: string, userId: string) =>
    rest(as, 'POST', `/${id}/transfer`, { userId })

  it('hands over everything, and leaves the previous owner with edit', async () => {
    const id = await create()
    await grant(id, 'user', 'ac-bob', 'view')
    expect((await transfer('alice', id, 'ac-bob')).status).toBe(204)
    expect(await levelOf('bob', id)).toEqual(both('owner'))
    expect(await levelOf('alice', id)).toEqual(both('edit'))
    // The new owner's grant is gone: it would outlive a later transfer.
    expect(await grants(id, 'bob')).toEqual(['user:ac-alice:edit'])
    expect((await transfer('alice', id, 'ac-alice')).status).toBe(403)
    expect((await share('bob', id, { visibility: 'org' })).error).toBe(false)
    expect((await rest('bob', 'DELETE', `/${id}`)).status).toBe(204)
  })

  it('lets an admin place an artifact whose owner is gone', async () => {
    const id = await create()
    await deleteUser(on, 'ac-alice', 'ac-admin')
    expect((await transfer('bob', id, 'ac-bob')).status).toBe(404)
    const placed = await adminRest('admin', 'POST', `/${id}/transfer`, { userId: 'ac-bob' })
    expect(placed.status).toBe(204)
    expect(await levelOf('bob', id)).toEqual(both('owner'))
    expect(await grants(id, 'bob')).toEqual([])
  })

  it('refuses the owner, and anyone who is not an active member', async () => {
    const id = await create()
    await on.DB.prepare(`UPDATE users SET status = 'suspended' WHERE id = 'ac-carol'`).run()
    for (const to of ['ac-alice', 'ac-carol', 'nobody']) {
      expect((await transfer('alice', id, to)).status, to).toBe(400)
    }
    expect(await levelOf('alice', id)).toEqual(both('owner'))
  })

  it('does nothing when the owner changed in the meantime', async () => {
    const id = await create()
    await grant(id, 'user', 'ac-carol', 'view')
    await transfer('alice', id, 'ac-bob')
    const late = { from: 'ac-alice', to: 'ac-carol', actorId: 'ac-alice' }
    expect(await transferArtifact(on, id, late)).toBe(false)
    expect(await grants(id, 'bob')).toEqual(['user:ac-alice:edit', 'user:ac-carol:view'])
  })
})

describe('the admin list', () => {
  it('names every page and its owner, and nothing else about it', async () => {
    const id = await create()
    const list = (await (await adminRest('admin', 'GET', '')).json()) as object[]
    expect(list).toEqual([
      {
        id,
        title: expect.any(String),
        updatedAt: expect.any(Number),
        owner: { id: 'ac-alice', email: 'alice@ac.test', name: 'Alice' },
        publicLink: null
      }
    ])
  })

  it('hands over and deletes what the admin cannot open', async () => {
    const id = await create()
    expect((await rest('admin', 'GET', `/${id}`)).status).toBe(404)
    expect((await rest('admin', 'DELETE', `/${id}`)).status).toBe(404)
    const to = (userId: string) => adminRest('admin', 'POST', `/${id}/transfer`, { userId })
    expect((await to('ac-alice')).status).toBe(400)
    expect((await to('nobody')).status).toBe(400)
    expect((await to('ac-admin')).status).toBe(204)
    expect(await levelOf('admin', id)).toEqual(both('owner'))
    expect(await levelOf('alice', id)).toEqual(both('edit'))
    await to('ac-alice')
    expect((await adminRest('admin', 'DELETE', `/${id}`)).status).toBe(204)
    expect(await levelOf('alice', id)).toEqual(both(null))
    expect((await adminRest('admin', 'DELETE', `/${id}`)).status).toBe(404)
  })

  it('is for admins only', async () => {
    const id = await create()
    expect((await adminRest('alice', 'GET', '')).status).toBe(403)
    expect((await adminRest('alice', 'DELETE', `/${id}`)).status).toBe(403)
    const move = await adminRest('bob', 'POST', `/${id}/transfer`, { userId: 'ac-bob' })
    expect(move.status).toBe(403)
    expect(await levelOf('alice', id)).toEqual(both('owner'))
  })
})

describe('records', () => {
  it('audits every change once, with who made it and how', async () => {
    const id = await create()
    await grant(id, 'user', 'ac-bob', 'view')
    await grant(id, 'user', 'ac-bob', 'view')
    await share('alice', id, { people: [{ person: 'bob@ac.test', level: 'edit' }] })
    await rest('alice', 'DELETE', `/${id}/grants/user/ac-bob`)
    await rest('alice', 'DELETE', `/${id}/grants/user/ac-bob`)
    await adminRest('admin', 'POST', `/${id}/transfer`, { userId: 'ac-bob' })
    const { results } = await on.DB.prepare(
      `SELECT action, actor_id, meta FROM audit_log WHERE target = ?1 ORDER BY rowid`
    )
      .bind(id)
      .all<{ action: string; actor_id: string; meta: string }>()
    expect(results.slice(1).map((r) => [r.action, r.actor_id, JSON.parse(r.meta)])).toEqual([
      ['artifact.grant', 'ac-alice', { via: 'app', userId: 'ac-bob', level: 'view', from: null }],
      [
        'artifact.grant',
        'ac-alice',
        { via: 'agent', userId: 'ac-bob', level: 'edit', from: 'view' }
      ],
      ['artifact.revoke', 'ac-alice', { via: 'app', userId: 'ac-bob', from: 'edit' }],
      ['artifact.transfer', 'ac-admin', { from: 'ac-alice', to: 'ac-bob' }]
    ])
  })
})

describe('search', () => {
  it('never returns a page that is only shared by name, though the index holds it', async () => {
    const id = await create()
    await grant(id, 'user', 'ac-bob', 'edit')
    const { currentRevId } = (await (await rest('bob', 'GET', `/${id}`)).json()) as ArtifactDetail
    const metadata = {
      kind: 'artifact',
      docId: id,
      revisionId: currentRevId,
      chunkIdx: 0,
      headings: [],
      text: 'v1'
    }
    const index = { query: async () => ({ matches: [{ score: 0.9, metadata }] }) }
    const searching = {
      ...on,
      DOCS_INDEX: index,
      DOCS_LEXICAL_INDEX: index,
      AI: {
        run: async (model: string, input: { text?: string[] }) => {
          if (!model.includes('bge-base')) throw new Error('off')
          return { data: (input.text ?? []).map(() => new Array(768).fill(0.1)) }
        }
      }
    } as unknown as Env
    const user: McpProps = { userId: 'ac-bob', email: 'bob@ac.test', role: 'user' }
    const found = async () => {
      const def = SHARED_BUILTINS.find((t) => t.name === 'search_docs')
      const agent = JSON.stringify(await def?.run({ query: 'v1' }, { env: searching, user }))
      const inApp = JSON.stringify(
        (await runSearch(searching, user.userId, { query: 'v1' })).results
      )
      return [agent.includes(id), inApp.includes(id)]
    }
    expect(await found()).toEqual([false, false])
    // The same index entry is found once the organization may see it.
    await rest('alice', 'PATCH', `/${id}`, { visibility: 'org' })
    expect(await found()).toEqual([true, true])
  })
})
