import { createExecutionContext, env } from 'cloudflare:test'
import { beforeEach, describe, expect, it } from 'vitest'
import { app } from '../../src/app'
import { signSession } from '../../src/auth/session'
import type { Env } from '../../src/env'

/**
 * The skills REST surface end to end (session cookie + CSRF, real D1 + R2):
 * nothing but the lifecycle route can put a skill live, a reader is served
 * the published copy, and the review policy holds on every route.
 */

const BASE = 'https://ctxlayer-skill-publishing.test'
const SESSION_SECRET = 'skill-publishing-integration-secret'
const CSRF = 'csrf-skill-publishing'

const openEnv = {
  ...(env as unknown as Record<string, unknown>),
  PUBLIC_BASE_URL: BASE,
  SESSION_COOKIE_SECRET: SESSION_SECRET
} as unknown as Env
const reviewEnv = { ...openEnv, SKILL_PUBLISH_POLICY: 'review' } as Env

type Who = 'sp-alice' | 'sp-bob' | 'sp-admin'

async function call(
  e: Env,
  as: Who,
  method: string,
  path: string,
  body?: unknown
): Promise<Response> {
  const role = as === 'sp-admin' ? 'admin' : 'user'
  const cookie = await signSession({ userId: as, role, epoch: 0 }, SESSION_SECRET)
  return app.request(
    `${BASE}${path}`,
    {
      method,
      headers: {
        cookie: `__Host-ctx_session=${cookie}; __Host-ctx_csrf=${CSRF}`,
        origin: BASE,
        'x-csrf': CSRF,
        'content-type': 'application/json'
      },
      body: body === undefined ? undefined : JSON.stringify(body)
    },
    e,
    createExecutionContext()
  )
}

const paragraph = (text: string) => ({
  blocks: [{ type: 'paragraph', content: [{ type: 'text', text, styles: {} }] }]
})

async function createDraft(e: Env, extra: Record<string, unknown> = {}): Promise<string> {
  const res = await call(e, 'sp-alice', 'POST', '/api/skills', {
    title: 'Deploy playbook',
    description: 'How we deploy',
    slug: 'sk-sp-deploy',
    ...extra
  })
  expect(res.status).toBe(201)
  return ((await res.json()) as { id: string }).id
}

const lifecycle = (e: Env, as: Who, id: string, action: string) =>
  call(e, as, 'POST', `/api/skills/${id}/lifecycle`, { action })
const detail = async (e: Env, as: Who, id: string) =>
  (await (await call(e, as, 'GET', `/api/skills/${id}`)).json()) as Record<string, unknown>
const bodyText = async (e: Env, as: Who, id: string) =>
  JSON.stringify(await (await call(e, as, 'GET', `/api/skills/${id}/content`)).json())

beforeEach(async () => {
  await openEnv.DB.batch([
    openEnv.DB.prepare('DELETE FROM skill_revisions'),
    openEnv.DB.prepare('DELETE FROM skills'),
    openEnv.DB.prepare('DELETE FROM users'),
    openEnv.DB.prepare(
      `INSERT INTO users (id, email, idp, idp_sub, role, created_at) VALUES
         ('sp-alice', 'alice@sp.test', 'github', 'sp-gh-alice', 'user', 0),
         ('sp-bob',   'bob@sp.test',   'github', 'sp-gh-bob',   'user', 0),
         ('sp-admin', 'admin@sp.test', 'github', 'sp-gh-admin', 'admin', 0)`
    )
  ])
})

describe('create + patch cannot publish', () => {
  it('ignores status / visibility on create and patch — always a private draft', async () => {
    const id = await createDraft(openEnv, { status: 'published', visibility: 'org' })
    expect(await detail(openEnv, 'sp-alice', id)).toMatchObject({
      status: 'draft',
      visibility: 'private'
    })
    const patch = await call(openEnv, 'sp-alice', 'PATCH', `/api/skills/${id}`, {
      status: 'published',
      visibility: 'org'
    })
    expect(patch.status).toBe(204)
    expect(await detail(openEnv, 'sp-alice', id)).toMatchObject({ status: 'draft' })
    // …and it stays invisible to someone else.
    expect((await call(openEnv, 'sp-bob', 'GET', `/api/skills/${id}`)).status).toBe(404)
  })

  it('imports a SKILL.md body on create, without its frontmatter', async () => {
    const id = await createDraft(openEnv, {
      bodyMd: '---\nname: sk-other\ndescription: ignored\n---\n\n# Deploy\n\nRun the pipeline.\n'
    })
    const text = await bodyText(openEnv, 'sp-alice', id)
    expect(text).toContain('Run the pipeline.')
    expect(text).not.toContain('sk-other')
  })
})

describe('lifecycle route', () => {
  it('refuses to publish an empty skill (422 with the issue)', async () => {
    const id = await createDraft(openEnv)
    const res = await lifecycle(openEnv, 'sp-alice', id, 'publish')
    expect(res.status).toBe(422)
    expect(await res.json()).toMatchObject({
      error: 'publish_blocked',
      issues: [{ code: 'empty_body', severity: 'error' }]
    })
  })

  it('serves a reader the published copy while the author edits on', async () => {
    const id = await createDraft(openEnv)
    await call(openEnv, 'sp-alice', 'PUT', `/api/skills/${id}/content`, paragraph('Version one.'))
    expect((await lifecycle(openEnv, 'sp-alice', id, 'publish')).status).toBe(200)
    await call(openEnv, 'sp-alice', 'PUT', `/api/skills/${id}/content`, paragraph('Version two.'))

    expect(await bodyText(openEnv, 'sp-bob', id)).toContain('Version one.')
    expect(await bodyText(openEnv, 'sp-alice', id)).toContain('Version two.')
    const md = await (await call(openEnv, 'sp-bob', 'GET', `/api/skills/${id}/export`)).text()
    expect(md).toContain('Version one.')
    expect(md).not.toContain('Version two.')

    // The author sees the pending edits flagged; the reader is told nothing.
    expect(await detail(openEnv, 'sp-alice', id)).toMatchObject({
      hasUnpublishedChanges: true,
      canWrite: true
    })
    expect(await detail(openEnv, 'sp-bob', id)).toMatchObject({
      hasUnpublishedChanges: false,
      canWrite: false
    })
  })

  it('is owner-or-admin: a reader cannot unpublish someone else\'s skill', async () => {
    const id = await createDraft(openEnv)
    await call(openEnv, 'sp-alice', 'PUT', `/api/skills/${id}/content`, paragraph('Text.'))
    await lifecycle(openEnv, 'sp-alice', id, 'publish')
    expect((await lifecycle(openEnv, 'sp-bob', id, 'unpublish')).status).toBe(403)
    expect((await lifecycle(openEnv, 'sp-admin', id, 'unpublish')).status).toBe(200)
  })
})

describe('review policy over REST', () => {
  it('holds a non-admin publish for an admin, who sees the candidate and approves it', async () => {
    const id = await createDraft(reviewEnv)
    await call(reviewEnv, 'sp-alice', 'PUT', `/api/skills/${id}/content`, paragraph('Candidate.'))
    expect(await detail(reviewEnv, 'sp-alice', id)).toMatchObject({ publishNeedsReview: true })

    const filed = await lifecycle(reviewEnv, 'sp-alice', id, 'publish')
    expect(await filed.json()).toMatchObject({ outcome: 'pending' })
    expect((await call(reviewEnv, 'sp-bob', 'GET', `/api/skills/${id}`)).status).toBe(404) // not live

    // Metadata is frozen for the author while the request is open.
    const patch = await call(reviewEnv, 'sp-alice', 'PATCH', `/api/skills/${id}`, {
      description: 'Changed under review'
    })
    expect(patch.status).toBe(409)

    // Only an admin can review.
    expect((await call(reviewEnv, 'sp-alice', 'GET', `/api/skills/${id}/review`)).status).toBe(403)
    expect(
      (await call(reviewEnv, 'sp-alice', 'POST', `/api/skills/${id}/review`, { decision: 'approve' }))
        .status
    ).toBe(403)
    const review = await call(reviewEnv, 'sp-admin', 'GET', `/api/skills/${id}/review`)
    expect(await review.json()).toMatchObject({ candidateMd: 'Candidate.', publishedMd: null })

    const approve = await call(reviewEnv, 'sp-admin', 'POST', `/api/skills/${id}/review`, {
      decision: 'approve'
    })
    expect(approve.status).toBe(204)
    expect(await bodyText(reviewEnv, 'sp-bob', id)).toContain('Candidate.')
  })

  it('shows the author a rejection note', async () => {
    const id = await createDraft(reviewEnv)
    await call(reviewEnv, 'sp-alice', 'PUT', `/api/skills/${id}/content`, paragraph('Candidate.'))
    await lifecycle(reviewEnv, 'sp-alice', id, 'publish')
    await call(reviewEnv, 'sp-admin', 'POST', `/api/skills/${id}/review`, {
      decision: 'reject',
      note: 'Name the pipeline.'
    })
    expect(await detail(reviewEnv, 'sp-alice', id)).toMatchObject({
      status: 'draft',
      reviewState: 'rejected',
      reviewNote: 'Name the pipeline.'
    })
  })
})

describe('attachments read gate', () => {
  it("does not list a private skill's attachments to a non-owner", async () => {
    const id = await createDraft(openEnv)
    expect((await call(openEnv, 'sp-bob', 'GET', `/api/skill-attachments?skillId=${id}`)).status).toBe(404)
    expect((await call(openEnv, 'sp-alice', 'GET', `/api/skill-attachments?skillId=${id}`)).status).toBe(200)
  })
})
