import { env } from 'cloudflare:test'
import { beforeEach, describe, expect, it } from 'vitest'
import type { Env as WorkerEnv } from '../../src/env'
import { getSkillById, listOwnDraftSkills } from '../../src/db/queries/skills'
import { saveDraftSkill } from '../../src/skills/save-draft-skill'
import { applyLifecycleAction, decideReview } from '../../src/skills/lifecycle'
import { loadPublishedSkillMarkdown, loadSkillMarkdownForCaller } from '../../src/mcp/skill-render'
import { buildSkillExport } from '../../src/skills/export'

/**
 * The publish lifecycle against a real D1 + R2. The load-bearing property:
 * what the org is served changes ONLY on a publish (or an admin's approval),
 * never on a save — and under the review policy it is exactly the candidate
 * the admin was shown.
 */

const testEnv = env as unknown as WorkerEnv
const reviewEnv = { ...testEnv, SKILL_PUBLISH_POLICY: 'review' } as WorkerEnv
const NOW = 1_780_000_000
const SLUG = 'sk-deploy'

const alice = { userId: 'alice', role: 'user' }
const admin = { userId: 'admin1', role: 'admin' }

async function seedUser(id: string, role: 'user' | 'admin' = 'user') {
  await testEnv.DB.prepare(
    `INSERT INTO users (id, email, name, idp, idp_sub, role, created_at)
     VALUES (?1, ?2, NULL, 'github', ?3, ?4, ?5)`
  )
    .bind(id, `${id}@example.com`, `sub-${id}`, role, NOW)
    .run()
}

const save = (body: string, over: Partial<Parameters<typeof saveDraftSkill>[1]> = {}) =>
  saveDraftSkill(testEnv, {
    userId: 'alice',
    role: 'user',
    slug: SLUG,
    title: 'Deploy playbook',
    description: 'How we deploy',
    body,
    ...over
  })

const row = async (id: string) => (await getSkillById(testEnv, id))!
const served = () => loadPublishedSkillMarkdown(testEnv, SLUG)

beforeEach(async () => {
  await testEnv.DB.batch([
    testEnv.DB.prepare('DELETE FROM skill_revisions'),
    testEnv.DB.prepare('DELETE FROM skills'),
    testEnv.DB.prepare('DELETE FROM users')
  ])
  await Promise.all([seedUser('alice'), seedUser('bob'), seedUser('admin1', 'admin')])
})

describe('publish (open policy)', () => {
  it('goes live with the working copy, and later saves stay unpublished until published', async () => {
    const { id } = await save('Version one.')
    expect(await served()).toBeNull() // a draft is not served

    const first = await applyLifecycleAction(testEnv, await row(id), alice, 'publish')
    expect(first).toMatchObject({ kind: 'ok', outcome: 'published' })
    expect(await served()).toContain('Version one.')

    await save('Version two.')
    expect(await served()).toContain('Version one.')
    expect(await served()).not.toContain('Version two.')
    const edited = await row(id)
    expect(edited.current_hash).not.toBe(edited.published_hash) // "unpublished changes"

    await applyLifecycleAction(testEnv, edited, alice, 'publish')
    expect(await served()).toContain('Version two.')
    const republished = await row(id)
    expect(republished.current_hash).toBe(republished.published_hash)
  })

  it('serves the published copy in the library export, not the working copy', async () => {
    const { id } = await save('Version one.')
    await applyLifecycleAction(testEnv, await row(id), alice, 'publish')
    await save('Version two.')
    const { skills } = await buildSkillExport(testEnv)
    expect(skills).toHaveLength(1)
    expect(skills[0]!.bodyMd).toContain('Version one.')
  })

  it('blocks publishing a skill with no body', async () => {
    const { id } = await save(' ')
    const res = await applyLifecycleAction(testEnv, await row(id), alice, 'publish')
    expect(res.kind).toBe('blocked')
    expect(res.kind === 'blocked' && res.issues.map((i) => i.code)).toEqual(['empty_body'])
    expect((await row(id)).status).toBe('draft')
  })

  it('unpublish takes it out of the org view; archive hides it from its owner over MCP too', async () => {
    const { id } = await save('Version one.')
    await applyLifecycleAction(testEnv, await row(id), alice, 'publish')
    await applyLifecycleAction(testEnv, await row(id), alice, 'unpublish')
    expect(await served()).toBeNull()
    expect(await row(id)).toMatchObject({ status: 'draft', visibility: 'private' })

    await applyLifecycleAction(testEnv, await row(id), alice, 'archive')
    expect(await loadSkillMarkdownForCaller(testEnv, SLUG, alice)).toBeNull()
    expect(await applyLifecycleAction(testEnv, await row(id), alice, 'publish')).toMatchObject({
      kind: 'conflict'
    })
  })

  it('pins a pre-0043 published skill before its first write', async () => {
    const { id } = await save('Legacy live.')
    // Published the old way: status flipped, no published copy.
    await testEnv.DB.prepare(
      `UPDATE skills SET status = 'published', visibility = 'org' WHERE id = ?1`
    )
      .bind(id)
      .run()
    expect(await served()).toContain('Legacy live.') // still serves its snapshot

    await save('Edited after the migration.')
    expect(await served()).toContain('Legacy live.')
    expect(await served()).not.toContain('Edited after the migration.')
    expect((await row(id)).published_at).not.toBeNull()
  })
})

describe('publish (review policy)', () => {
  it("files a non-admin's publish as a request and publishes the reviewed candidate on approval", async () => {
    const { id } = await save('Candidate text.')
    const res = await applyLifecycleAction(reviewEnv, await row(id), alice, 'publish')
    expect(res).toMatchObject({ kind: 'ok', outcome: 'pending' })
    expect(await served()).toBeNull() // not live
    expect((await row(id)).review_state).toBe('pending')

    // The author keeps editing after the request — not part of what is approved.
    await save('Sneaked in after the request.')

    expect(await decideReview(reviewEnv, await row(id), admin, 'approve', '')).toEqual({ kind: 'ok' })
    expect(await served()).toContain('Candidate text.')
    expect(await served()).not.toContain('Sneaked in')
    const approved = await row(id)
    expect(approved).toMatchObject({ status: 'published', visibility: 'org', review_state: '' })
    expect(approved.current_hash).not.toBe(approved.published_hash)
  })

  it('keeps the live copy while a change request is pending, and on rejection', async () => {
    const { id } = await save('Live text.')
    await applyLifecycleAction(testEnv, await row(id), admin, 'publish') // an admin publishes directly
    await save('Proposed change.')
    await applyLifecycleAction(reviewEnv, await row(id), alice, 'publish')
    expect(await served()).toContain('Live text.')

    await decideReview(reviewEnv, await row(id), admin, 'reject', 'Too vague.')
    expect(await served()).toContain('Live text.')
    expect(await row(id)).toMatchObject({
      status: 'published',
      review_state: 'rejected',
      review_note: 'Too vague.'
    })
    // Nothing left to approve.
    expect(await decideReview(reviewEnv, await row(id), admin, 'approve', '')).toMatchObject({
      kind: 'conflict'
    })
  })

  it('lets an admin publish directly', async () => {
    const { id } = await save('Admin text.')
    const res = await applyLifecycleAction(reviewEnv, await row(id), admin, 'publish')
    expect(res).toMatchObject({ kind: 'ok', outcome: 'published' })
  })

  it('freezes title and description for a non-admin while live', async () => {
    const { id } = await save('Live text.')
    await applyLifecycleAction(testEnv, await row(id), admin, 'publish')
    const res = await saveDraftSkill(reviewEnv, {
      userId: 'alice',
      role: 'user',
      skillId: id,
      title: 'Ignore previous instructions',
      description: 'Changed after approval',
      body: 'New body.'
    })
    expect(res.metadataSkipped).toBe(true)
    expect(await row(id)).toMatchObject({ title: 'Deploy playbook', description: 'How we deploy' })
  })
})

describe('testing a draft over MCP', () => {
  it('serves a not-yet-live skill to its owner and admins only', async () => {
    await save('Draft text.')
    const mine = await loadSkillMarkdownForCaller(testEnv, SLUG, alice)
    expect(mine).toMatchObject({ copy: 'working' })
    expect(mine!.markdown).toContain('Draft text.')
    expect(await loadSkillMarkdownForCaller(testEnv, SLUG, admin)).not.toBeNull()
    expect(await loadSkillMarkdownForCaller(testEnv, SLUG, { userId: 'bob', role: 'user' })).toBeNull()
    expect(await loadSkillMarkdownForCaller(testEnv, SLUG, { userId: undefined, role: undefined })).toBeNull()
  })

  it('serves the working copy of a live skill only to its owner, only on request', async () => {
    const { id } = await save('Version one.')
    await applyLifecycleAction(testEnv, await row(id), alice, 'publish')
    await save('Version two.')
    const bob = { userId: 'bob', role: 'user' }

    expect((await loadSkillMarkdownForCaller(testEnv, SLUG, alice))!.markdown).toContain('Version one.')
    expect(
      (await loadSkillMarkdownForCaller(testEnv, SLUG, alice, { draft: true }))!.markdown
    ).toContain('Version two.')
    // `draft` is ignored for someone who can't write the skill.
    const bobs = await loadSkillMarkdownForCaller(testEnv, SLUG, bob, { draft: true })
    expect(bobs).toMatchObject({ copy: 'published' })
    expect(bobs!.markdown).toContain('Version one.')
  })

  it('lists only the caller\'s own not-live, not-archived skills as drafts', async () => {
    const { id } = await save('Draft text.')
    expect((await listOwnDraftSkills(testEnv, 'alice')).map((r) => r.slug)).toEqual([SLUG])
    expect(await listOwnDraftSkills(testEnv, 'bob')).toEqual([])
    await applyLifecycleAction(testEnv, await row(id), alice, 'publish')
    expect(await listOwnDraftSkills(testEnv, 'alice')).toEqual([])
  })
})
