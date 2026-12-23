import { createExecutionContext, env } from 'cloudflare:test'
import * as decoding from 'lib0/decoding'
import * as encoding from 'lib0/encoding'
import { expect, it } from 'vitest'
import * as sync from 'y-protocols/sync'
import * as Y from 'yjs'
import { app } from '../../src/app'
import { signSession } from '../../src/auth/session'
import { createDoc } from '../../src/db/queries/docs'
import { upsertUser } from '../../src/db/queries/users'
import type { Env as WorkerEnv } from '../../src/env'

/** Edits made while a tab was disconnected reach the room when it reconnects. */

const BASE = 'https://ctxlayer-collab-resync.test'
const SESSION_SECRET = 'collab-resync-integration-secret'
const MESSAGE_SYNC = 0

const testEnv = {
  ...(env as unknown as Record<string, unknown>),
  PUBLIC_BASE_URL: BASE,
  SESSION_COOKIE_SECRET: SESSION_SECRET
} as unknown as WorkerEnv

async function seedUser(name: string, role: 'admin' | 'user') {
  const { user } = await upsertUser(
    testEnv,
    { idp: 'github', idpSub: name, email: `${name}@test.example`, name, avatarUrl: null },
    'active'
  )
  await testEnv.DB.prepare('UPDATE users SET role = ?1 WHERE id = ?2').bind(role, user.id).run()
  return user
}

/** Connects `doc` the way the editor does: sync step 1 on open, then answer. */
async function connect(user: { id: string; session_epoch: number }, docId: string, doc: Y.Doc) {
  const cookie = await signSession(
    { userId: user.id, role: 'user', epoch: user.session_epoch },
    SESSION_SECRET
  )
  const res = await app.request(
    `${BASE}/collab/${docId}`,
    { headers: { upgrade: 'websocket', origin: BASE, cookie: `__Host-ctx_session=${cookie}` } },
    testEnv,
    createExecutionContext()
  )
  expect(res.status).toBe(101)
  const ws = res.webSocket!
  ws.binaryType = 'arraybuffer'
  ws.addEventListener('message', (ev) => {
    const decoder = decoding.createDecoder(new Uint8Array(ev.data as ArrayBuffer))
    if (decoding.readVarUint(decoder) !== MESSAGE_SYNC) return
    const reply = encoding.createEncoder()
    encoding.writeVarUint(reply, MESSAGE_SYNC)
    sync.readSyncMessage(decoder, reply, doc, ws)
    if (encoding.length(reply) > 1) ws.send(encoding.toUint8Array(reply))
  })
  ws.accept()
  const hello = encoding.createEncoder()
  encoding.writeVarUint(hello, MESSAGE_SYNC)
  sync.writeSyncStep1(hello, doc)
  ws.send(encoding.toUint8Array(hello))
  return ws
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 200))

/** The text a peer who stayed connected sees after someone reconnects with an edit. */
async function textAfterReconnect(name: string, role: 'admin' | 'user'): Promise<string> {
  const stayer = await seedUser(`${name}-stayer`, 'admin')
  const returner = await seedUser(`${name}-returner`, role)
  const { id } = await createDoc(testEnv, { title: name, createdBy: stayer.id })
  const seen = new Y.Doc()
  const local = new Y.Doc()
  const open = await connect(stayer, id, seen)
  const first = await connect(returner, id, local)
  await settle()
  first.close()
  local.getText('test').insert(0, 'written while signed out')
  const second = await connect(returner, id, local)
  await settle()
  open.close()
  second.close()
  return seen.getText('test').toString()
}

it('takes in edits made while disconnected, in a room that stayed open', async () => {
  expect(await textAfterReconnect('resync-editor', 'admin')).toBe('written while signed out')
})

it('still ignores them from someone who can only read', async () => {
  expect(await textAfterReconnect('resync-reader', 'user')).toBe('')
})
