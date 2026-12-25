import { createExecutionContext, env } from 'cloudflare:test'
import { beforeEach, describe, expect, it } from 'vitest'
import { app } from '../../src/app'
import { signSession } from '../../src/auth/session'
import { createDoc, softDeleteDoc } from '../../src/db/queries/docs'
import { queueDeletedDocCleanup } from '../../src/docs/delete-doc'
import type { Env, McpProps } from '../../src/env'
import { SHARED_BUILTINS } from '../../src/mcp/builtins'
import { reindexConsumer } from '../../src/queues/reindex-consumer'
import { writeSourceMarkdown } from '../../src/storage/docs-r2'

/** A deleted doc leaves the search results at once, and the index soon after. */

const APP = 'https://ctx.deleted.test'
const SECRET = 'deleted-docs-integration-secret'
const CSRF = 'csrf-deleted'
const ALICE: McpProps = { userId: 'dd-alice', email: 'alice@dd.test', role: 'admin' }

interface Vec {
  id: string
  metadata: Record<string, unknown>
}
/** Returns everything it holds, so a doc is absent only if something kept it out. */
class FakeIndex {
  rows = new Map<string, Vec>()
  down = false
  async upsert(vs: Vec[]) {
    for (const v of vs) this.rows.set(v.id, v)
  }
  async deleteByIds(ids: string[]) {
    if (this.down) throw new Error('index down')
    for (const id of ids) this.rows.delete(id)
  }
  async query() {
    return { matches: [...this.rows.values()].map((v) => ({ score: 0.9, metadata: v.metadata })) }
  }
}

let index: FakeIndex
let lexical: FakeIndex
let queue: unknown[]
let queueDown: boolean
let onEmbed: (() => Promise<void>) | null
let on: Env

async function drain(): Promise<number> {
  let retried = 0
  const messages = queue.splice(0).map((body, i) => ({
    id: String(i),
    body,
    attempts: 1,
    ack() {},
    retry() {
      retried++
    }
  }))
  await reindexConsumer({ messages } as unknown as MessageBatch, on, createExecutionContext())
  return retried
}

async function found(): Promise<string[]> {
  const search = SHARED_BUILTINS.find((t) => t.name === 'search_docs')
  const res = await search?.run({ query: 'numbers', k: 50 }, { env: on, user: ALICE })
  const { matches } = res?.structuredContent as { matches: { docId: string }[] }
  return [...new Set(matches.map((m) => m.docId))]
}

async function indexed(title: string): Promise<string> {
  const { id } = await createDoc(on, { title, createdBy: ALICE.userId })
  await writeSourceMarkdown(on, id, `# ${title}\n\nnumbers\n`)
  queue.push({ docId: id, revisionId: 'r', source: 'git' })
  await drain()
  return id
}

async function remove(id: string): Promise<void> {
  const cookie = await signSession({ userId: ALICE.userId, role: 'admin', epoch: 0 }, SECRET)
  const res = await app.request(
    `${APP}/api/docs/${id}`,
    {
      method: 'DELETE',
      headers: {
        origin: APP,
        'x-csrf': CSRF,
        cookie: `__Host-ctx_session=${cookie}; __Host-ctx_csrf=${CSRF}`
      }
    },
    on,
    createExecutionContext()
  )
  expect(res.status).toBe(204)
}

const chunkCount = (id: string) =>
  on.DB.prepare('SELECT chunk_count FROM documents WHERE id = ?1').bind(id).first('chunk_count')

beforeEach(async () => {
  index = new FakeIndex()
  lexical = new FakeIndex()
  queue = []
  queueDown = false
  onEmbed = null
  on = {
    ...(env as unknown as Record<string, unknown>),
    PUBLIC_BASE_URL: APP,
    SESSION_COOKIE_SECRET: SECRET,
    DOCS_INDEX: index,
    DOCS_LEXICAL_INDEX: lexical,
    DOC_REINDEX_QUEUE: {
      send: async (m: unknown) => {
        if (queueDown) throw new Error('queue down')
        queue.push(m)
      },
      sendBatch: async (ms: { body: unknown }[]) => void queue.push(...ms.map((m) => m.body))
    },
    AI: {
      // The query rewrite and the reranker are best-effort: let both fail.
      run: async (model: string, input: { text?: string[] }) => {
        if (!model.includes('bge-base')) throw new Error('off')
        await onEmbed?.()
        return { data: (input.text ?? []).map(() => new Array(768).fill(0.1)) }
      }
    }
  } as unknown as Env
  await on.DB.batch([
    on.DB.prepare('DELETE FROM documents'),
    on.DB.prepare('DELETE FROM users'),
    on.DB.prepare(
      `INSERT INTO users (id, email, name, idp, idp_sub, role, created_at)
       VALUES ('dd-alice', 'alice@dd.test', 'Alice', 'github', 'dd1', 'admin', 0)`
    )
  ])
})

describe('a deleted doc', () => {
  it('is not found any more, and its text leaves both indexes', async () => {
    const kept = await indexed('Kept')
    const gone = await indexed('Gone')
    expect((await found()).sort()).toEqual([kept, gone].sort())

    await remove(gone)
    // Hidden before the queue has done anything.
    expect(await found()).toEqual([kept])
    expect(await drain()).toBe(0)
    for (const store of [index, lexical]) {
      expect([...store.rows.keys()].map((k) => k.split(':')[0])).toEqual([kept])
    }
    expect(await chunkCount(gone)).toBe(0)
    expect(await chunkCount(kept)).toBe(1)
  })

  it('is cleared when it was deleted while being indexed', async () => {
    let id = ''
    onEmbed = async () => {
      onEmbed = null
      await remove(id)
      const during = queue.splice(0)
      expect(during).toHaveLength(1)
    }
    const doc = await createDoc(on, { title: 'Racy', createdBy: ALICE.userId })
    id = doc.id
    await writeSourceMarkdown(on, id, 'numbers')
    queue.push({ docId: id, revisionId: 'r', source: 'git' })
    await drain()
    expect(index.rows.size).toBe(0)
  })

  it('is tried again when the index is down', async () => {
    const id = await indexed('Stuck')
    await remove(id)
    index.down = true
    expect(await drain()).toBe(1)
    expect(await chunkCount(id)).toBe(1)
  })
})

describe('the nightly cleanup', () => {
  it('catches docs deleted earlier or whose message was lost, and only those', async () => {
    const kept = await indexed('Kept')
    const old = await indexed('Deleted before this existed')
    await softDeleteDoc(on, old)
    const lost = await indexed('Message lost')
    queueDown = true
    await remove(lost)
    expect(queue).toEqual([])

    expect((await queueDeletedDocCleanup(on)).summary).toEqual({ queued: 2 })
    await drain()
    expect([...index.rows.keys()]).toEqual([`${kept}:0`])
    expect((await queueDeletedDocCleanup(on)).summary).toEqual({ queued: 0 })
  })
})
