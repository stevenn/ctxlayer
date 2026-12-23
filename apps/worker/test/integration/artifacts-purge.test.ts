import { createExecutionContext, env, waitOnExecutionContext } from 'cloudflare:test'
import { beforeEach, describe, expect, it } from 'vitest'
import { addComment } from '../../src/artifacts/comments'
import { changeData } from '../../src/artifacts/data'
import { purgeDeletedArtifacts } from '../../src/artifacts/purge'
import { publishNewArtifact, publishVersion } from '../../src/artifacts/publish'
import { markArtifactCommentsRead } from '../../src/db/queries/artifact-comments'
import type { Env } from '../../src/env'
import worker from '../../src/index'
import { putArtifactHtml } from '../../src/storage/artifacts-r2'

/** The nightly removal of artifacts deleted more than 30 days ago. */

const DAY = 24 * 60 * 60
const NOW = 1_800_000_000
const html = new TextEncoder().encode('<p>x')

let deletedVectors: string[]
let indexDown: boolean
const index = {
  deleteByIds: async (ids: string[]) => {
    if (indexDown) throw new Error('index down')
    deletedVectors.push(...ids)
  }
}
const on = {
  ...(env as unknown as Record<string, unknown>),
  DOCS_INDEX: index,
  DOCS_LEXICAL_INDEX: undefined
} as unknown as Env

const files = async (id = '') =>
  (await on.DOCS_BUCKET.list({ prefix: `artifacts/${id}` })).objects.length
const rows = async (table: string) =>
  (await on.DB.prepare(`SELECT count(*) AS n FROM ${table}`).first<{ n: number }>())?.n

async function page(deletedDaysAgo: number | null, chunks = 0): Promise<string> {
  const id = await publishNewArtifact(
    on,
    'pu-alice',
    { title: 'T', description: 'D', tags: { teams: [], products: [], tags: ['q4'] } },
    html
  )
  await on.DB.prepare('UPDATE artifacts SET deleted_at = ?1, chunk_count = ?2 WHERE id = ?3')
    .bind(deletedDaysAgo === null ? null : NOW - deletedDaysAgo * DAY, chunks, id)
    .run()
  return id
}

beforeEach(async () => {
  deletedVectors = []
  indexDown = false
  const { objects } = await on.DOCS_BUCKET.list({ prefix: 'artifacts/' })
  if (objects.length) await on.DOCS_BUCKET.delete(objects.map((o) => o.key))
  await on.DB.batch([
    on.DB.prepare('DELETE FROM artifacts'),
    on.DB.prepare('DELETE FROM job_runs'),
    on.DB.prepare('DELETE FROM users'),
    on.DB.prepare(
      `INSERT INTO users (id, email, name, idp, idp_sub, role, created_at)
       VALUES ('pu-alice', 'alice@pu.test', 'Alice', 'github', 'pu1', 'user', 0)`
    )
  ])
})

describe('purging deleted artifacts', () => {
  it('removes rows, tags, every version file and leftover vectors', async () => {
    const id = await page(31, 2)
    await publishVersion(on, { id, current_rev_id: 'x' }, { userId: 'pu-alice', bytes: html })
    await putArtifactHtml(on, id, 'never-recorded', html)
    expect(await files(id)).toBe(3)
    const by = { actorId: 'pu-alice', via: 'app' as const }
    await on.DB.prepare('UPDATE artifacts SET deleted_at = NULL').run()
    const added = await addComment(on, id, { text: 'thread' }, by)
    if ('error' in added) throw new Error(added.error)
    await addComment(on, id, { text: 'reply', threadId: added.id }, by)
    await markArtifactCommentsRead(on, id, 'pu-alice', 99)
    const data = { id, data_open: 0, data_version: 0 }
    await changeData(on, data, 'owner', [{ key: 'a', value: 1, personal: true }], by)
    expect([await rows('artifact_data'), await rows('artifact_data_writes')]).toEqual([1, 1])
    await on.DB.prepare('UPDATE artifacts SET deleted_at = ?1')
      .bind(NOW - 31 * DAY)
      .run()
    expect([await rows('artifact_comments'), await rows('artifact_comment_reads')]).toEqual([2, 1])

    expect(await purgeDeletedArtifacts(on, NOW)).toEqual({
      status: 'ok',
      summary: { removed: 1, failed: 0 }
    })
    expect(await files()).toBe(0)
    for (const table of [
      'artifacts',
      'artifact_revisions',
      'artifact_tags',
      'artifact_comments',
      'artifact_comment_reads',
      'artifact_data',
      'artifact_data_writes'
    ]) {
      expect(await rows(table)).toBe(0)
    }
    expect(deletedVectors).toEqual([`${id}:0`, `${id}:1`])
  })

  it('leaves live pages, and those deleted within 30 days', async () => {
    const kept = [await page(null), await page(29), await page(30)]
    expect((await purgeDeletedArtifacts(on, NOW)).summary).toEqual({ removed: 0, failed: 0 })
    expect(await rows('artifacts')).toBe(3)
    for (const id of kept) expect(await files(id)).toBe(1)
  })

  it('keeps what it could not finish for the next night, and does the rest', async () => {
    const stuck = await page(40, 1)
    await page(35)
    indexDown = true
    expect(await purgeDeletedArtifacts(on, NOW)).toMatchObject({
      status: 'partial',
      summary: { removed: 1, failed: 1 }
    })
    expect(await files(stuck)).toBe(1)
    indexDown = false
    expect((await purgeDeletedArtifacts(on, NOW)).summary).toEqual({ removed: 1, failed: 0 })
    expect(await files()).toBe(0)
  })

  it('runs from the nightly trigger and shows up in the job log', async () => {
    await page(31)
    const ctx = createExecutionContext()
    const at = { cron: '0 3 * * *', scheduledTime: NOW * 1000, noRetry() {} }
    await worker.scheduled?.(at as ScheduledController, on, ctx)
    await waitOnExecutionContext(ctx)
    expect(await rows('artifacts')).toBe(0)
    const run = await on.DB.prepare(
      `SELECT status, summary FROM job_runs WHERE task = 'artifact-purge'`
    ).first<{ status: string; summary: string }>()
    expect(run?.status).toBe('ok')
    expect(JSON.parse(run?.summary ?? '{}')).toEqual({ removed: 1, failed: 0 })
  })
})
