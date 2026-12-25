import { createExecutionContext, env } from 'cloudflare:test'
import * as decoding from 'lib0/decoding'
import * as encoding from 'lib0/encoding'
import { beforeEach, describe, expect, it } from 'vitest'
import * as sync from 'y-protocols/sync'
import * as Y from 'yjs'
import { app } from '../../src/app'
import { signSession } from '../../src/auth/session'
import { COLLAB_FRAGMENT } from '../../src/collab/yjs-blocks'
import { getDocGitOrigin, getGitSourceById } from '../../src/db/queries/git-sources'
import { upsertUser } from '../../src/db/queries/users'
import type { Env as WorkerEnv } from '../../src/env'
import { importGitFile } from '../../src/git/sync'
import { readSnapshot, readSourceMarkdown } from '../../src/storage/docs-r2'

/** Opening a git doc in the editor loads its text; only a change is an edit. */

const BASE = 'https://ctxlayer-git-seed.test'
const SECRET = 'git-doc-seed-integration-secret'
const MESSAGE_SYNC = 0
const testEnv = {
  ...(env as unknown as Record<string, unknown>),
  PUBLIC_BASE_URL: BASE,
  SESSION_COOKIE_SECRET: SECRET,
  DOC_REINDEX_QUEUE: { send: async () => {} }
} as unknown as WorkerEnv

const settle = () => new Promise((resolve) => setTimeout(resolve, 250))
const state = async (id: string) => (await getDocGitOrigin(testEnv, id))?.git_sync_state

async function importFile(text: string, docId?: string): Promise<string> {
  const source = await getGitSourceById(testEnv, 'gs-seed')
  if (!source) throw new Error('source not seeded')
  return importGitFile(testEnv, source, { path: 'a.md', text, blobSha: text }, 'c', docId)
}

/** Opens the doc like the editor; later changes to `doc` are sent as updates. */
async function open(docId: string, doc: Y.Doc): Promise<WebSocket> {
  const { user } = await upsertUser(
    testEnv,
    { idp: 'github', idpSub: 'seeder', email: 's@test.example', name: 's', avatarUrl: null },
    'active'
  )
  await testEnv.DB.prepare(`UPDATE users SET role = 'admin' WHERE id = ?1`).bind(user.id).run()
  const cookie = await signSession(
    { userId: user.id, role: 'admin', epoch: user.session_epoch },
    SECRET
  )
  const res = await app.request(
    `${BASE}/collab/${docId}`,
    { headers: { upgrade: 'websocket', origin: BASE, cookie: `__Host-ctx_session=${cookie}` } },
    testEnv,
    createExecutionContext()
  )
  const ws = res.webSocket!
  ws.binaryType = 'arraybuffer'
  const send = (write: (encoder: encoding.Encoder) => void) => {
    const encoder = encoding.createEncoder()
    encoding.writeVarUint(encoder, MESSAGE_SYNC)
    write(encoder)
    if (encoding.length(encoder) > 1) ws.send(encoding.toUint8Array(encoder))
  }
  ws.addEventListener('message', (ev) => {
    const decoder = decoding.createDecoder(new Uint8Array(ev.data as ArrayBuffer))
    if (decoding.readVarUint(decoder) !== MESSAGE_SYNC) return
    send((encoder) => sync.readSyncMessage(decoder, encoder, doc, ws))
  })
  doc.on('update', (update: Uint8Array, origin: unknown) => {
    if (origin !== ws) send((encoder) => sync.writeUpdate(encoder, update))
  })
  ws.accept()
  send((encoder) => sync.writeSyncStep1(encoder, doc))
  await settle()
  return ws
}

/** Puts one paragraph in the doc, as the editor stores it. Returns its text. */
function load(doc: Y.Doc, text: string): Y.XmlText {
  const content = new Y.XmlText(text)
  doc.transact(() => {
    const paragraph = new Y.XmlElement('paragraph')
    paragraph.insert(0, [content])
    const block = new Y.XmlElement('blockContainer')
    block.setAttribute('id', 'b1')
    block.insert(0, [paragraph])
    const group = new Y.XmlElement('blockGroup')
    group.insert(0, [block])
    doc.getXmlFragment(COLLAB_FRAGMENT).insert(0, [group])
  })
  return content
}

beforeEach(async () => {
  await testEnv.DB.batch([
    testEnv.DB.prepare('DELETE FROM documents'),
    testEnv.DB.prepare('DELETE FROM git_sources'),
    testEnv.DB.prepare(
      `INSERT INTO git_sources (id, slug, display_name, provider, branch, created_at, updated_at)
       VALUES ('gs-seed', 'gs-seed', 'GS', 'github', 'main', 1, 1)`
    )
  ])
})

describe('a git doc opened in the editor', () => {
  it('stays in sync when nothing is changed, and takes the next version', async () => {
    const id = await importFile('old text\n')
    const doc = new Y.Doc()
    const ws = await open(id, doc)
    load(doc, 'old text')
    await settle()
    expect((await readSnapshot(testEnv, id))?.blocks).toHaveLength(1)
    expect(await state(id)).toBe('clean')
    ws.close()
    await settle()

    await importFile('new text\n', id)
    // Without a stored copy, readers use the new file.
    expect(await readSnapshot(testEnv, id)).toBeNull()
    expect(await readSourceMarkdown(testEnv, id)).toBe('new text\n')
    const reopened = new Y.Doc()
    ;(await open(id, reopened)).close()
    expect(reopened.getXmlFragment(COLLAB_FRAGMENT).length).toBe(0)
  })

  it('counts as edited once the text changes, and keeps that text', async () => {
    const id = await importFile('old text\n')
    const doc = new Y.Doc()
    const ws = await open(id, doc)
    const text = load(doc, 'old text')
    text.insert(0, 'my ')
    await settle()
    expect(await state(id)).toBe('local_edits')
    ws.close()
    await importFile('new text\n', id)
    expect(JSON.stringify(await readSnapshot(testEnv, id))).toContain('my old text')
  })

  it('counts as edited when text arrives that was written offline', async () => {
    const id = await importFile('old text\n')
    const doc = new Y.Doc()
    load(doc, 'old text, changed on the train')
    const ws = await open(id, doc)
    expect(await state(id)).toBe('local_edits')
    ws.close()
  })

  it('counts as edited when an empty file is typed into', async () => {
    const id = await importFile('---\ntitle: Empty\n---\n')
    const doc = new Y.Doc()
    const ws = await open(id, doc)
    load(doc, 'first words')
    await settle()
    expect(await state(id)).toBe('local_edits')
    ws.close()
  })
})
