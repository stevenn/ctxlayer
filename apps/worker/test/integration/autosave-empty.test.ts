import { env } from 'cloudflare:test'
import { beforeEach, describe, expect, it } from 'vitest'
import { saveRevisionContent } from '../../src/api/revision-save'
import { docRevisionQueries } from '../../src/db/queries/docs'
import type { Env as WorkerEnv } from '../../src/env'
import {
  contentDigest,
  deleteRevisionObjects,
  readSnapshot,
  writeRevisionAndSnapshot
} from '../../src/storage/docs-r2'

/** An autosave with no blocks comes from a closing editor and must not blank the doc. */

const testEnv = env as unknown as WorkerEnv
const NOW = 1_780_000_000
const ctx = { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext

const save = (blocks: unknown[], explicit: boolean) =>
  saveRevisionContent(
    testEnv,
    ctx,
    { queries: docRevisionQueries, contentDigest, writeRevisionAndSnapshot, deleteRevisionObjects },
    {
      parentId: 'd-empty',
      userId: 'u-empty',
      raw: new TextEncoder().encode(JSON.stringify({ blocks })).buffer as ArrayBuffer,
      explicit
    }
  )

beforeEach(async () => {
  await testEnv.DB.batch([
    testEnv.DB.prepare('DELETE FROM documents'),
    testEnv.DB.prepare(`DELETE FROM users WHERE id = 'u-empty'`),
    testEnv.DB.prepare(
      `INSERT INTO users (id, email, idp, idp_sub, role, created_at)
       VALUES ('u-empty', 'e@example.com', 'github', 'sub-empty', 'user', ?1)`
    ).bind(NOW),
    testEnv.DB.prepare(
      `INSERT INTO documents (id, title, slug, created_by, created_at, updated_at)
       VALUES ('d-empty', 'Doc', 'd-empty', 'u-empty', ?1, ?1)`
    ).bind(NOW)
  ])
})

describe('autosave without blocks', () => {
  it('keeps the saved content and its revision', async () => {
    const blocks = [{ type: 'paragraph', content: [{ type: 'text', text: 'keep me', styles: {} }] }]
    const saved = await save(blocks, true)
    const blank = await save([], false)
    if (saved.kind !== 'saved') throw new Error('first save failed')
    expect(blank).toMatchObject({ kind: 'saved', wrote: false, revisionId: saved.revisionId })
    expect((await readSnapshot(testEnv, 'd-empty'))?.blocks).toEqual(blocks)
  })
})
