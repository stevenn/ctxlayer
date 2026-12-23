import { createExecutionContext, env } from 'cloudflare:test'
import * as encoding from 'lib0/encoding'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as sync from 'y-protocols/sync'
import * as Y from 'yjs'
import { app } from '../../src/app'
import { signSession } from '../../src/auth/session'
import { createDoc } from '../../src/db/queries/docs'
import { bumpSessionEpoch, setUserStatus, upsertUser } from '../../src/db/queries/users'
import type { Env as WorkerEnv } from '../../src/env'

/**
 * A collab socket outlives the request that authenticated it, so the room
 * re-checks each socket's session while it is open.
 */

const BASE = 'https://ctxlayer-collab-sessions.test'
const SESSION_SECRET = 'collab-sessions-integration-secret'
const PAST_CHECK_WINDOW_MS = 6_000

const testEnv = {
  ...(env as unknown as Record<string, unknown>),
  PUBLIC_BASE_URL: BASE,
  SESSION_COOKIE_SECRET: SESSION_SECRET
} as unknown as WorkerEnv

async function seedUser(name: string) {
  const { user } = await upsertUser(
    testEnv,
    { idp: 'github', idpSub: name, email: `${name}@test.example`, name, avatarUrl: null },
    'active'
  )
  return user
}

type User = Awaited<ReturnType<typeof seedUser>>

async function connect(user: User, docId: string, epoch = user.session_epoch) {
  const cookie = await signSession({ userId: user.id, role: user.role, epoch }, SESSION_SECRET)
  const res = await app.request(
    `${BASE}/collab/${docId}`,
    { headers: { upgrade: 'websocket', origin: BASE, cookie: `__Host-ctx_session=${cookie}` } },
    testEnv,
    createExecutionContext()
  )
  expect(res.status).toBe(101)
  const ws = res.webSocket!
  const peer = { ws, received: 0, closeCode: null as number | null }
  ws.addEventListener('message', () => {
    peer.received += 1
  })
  ws.addEventListener('close', (ev) => {
    peer.closeCode = ev.code
  })
  ws.accept()
  return peer
}

function edit(text: string): Uint8Array {
  const doc = new Y.Doc()
  doc.getText('test').insert(0, text)
  const encoder = encoding.createEncoder()
  encoding.writeVarUint(encoder, 0)
  sync.writeUpdate(encoder, Y.encodeStateAsUpdate(doc))
  return encoding.toUint8Array(encoder)
}

function passCheckWindow() {
  const later = Date.now() + PAST_CHECK_WINDOW_MS
  vi.spyOn(Date, 'now').mockImplementation(() => later)
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 150))

/** Two editors in one room, each having seen the other's first edit. */
async function openRoom(name: string) {
  const leaver = await seedUser(`${name}-leaver`)
  const stayer = await seedUser(`${name}-stayer`)
  await testEnv.DB.prepare(`UPDATE users SET role = 'admin' WHERE id IN (?1, ?2)`)
    .bind(leaver.id, stayer.id)
    .run()
  const doc = await createDoc(testEnv, { title: name, createdBy: leaver.id })
  const a = await connect(leaver, doc.id)
  const b = await connect(stayer, doc.id)
  a.ws.send(edit('from a'))
  b.ws.send(edit('from b'))
  await vi.waitFor(() => {
    expect(a.received).toBeGreaterThan(0)
    expect(b.received).toBeGreaterThan(0)
  })
  await settle()
  a.received = 0
  b.received = 0
  return { leaver, a, b, docId: doc.id }
}

describe('open collab sockets', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('stay open while the session is current', async () => {
    const { a, b } = await openRoom('current')
    passCheckWindow()
    a.ws.send(edit('still here'))
    await vi.waitFor(() => expect(b.received).toBe(1))
    expect(a.closeCode).toBeNull()
  })

  it('close instead of applying an edit after sign-out', async () => {
    const { leaver, a, b } = await openRoom('sign-out-write')
    await bumpSessionEpoch(testEnv, leaver.id)
    passCheckWindow()
    a.ws.send(edit('too late'))
    a.ws.send(edit('also too late'))
    await vi.waitFor(() => expect(a.closeCode).toBe(4401))
    await settle()
    expect(b.received).toBe(0)
    expect(b.closeCode).toBeNull()
  })

  it('close before the next edit of someone else is delivered', async () => {
    const { leaver, a, b } = await openRoom('sign-out-read')
    await bumpSessionEpoch(testEnv, leaver.id)
    passCheckWindow()
    b.ws.send(edit('not for a'))
    await vi.waitFor(() => expect(a.closeCode).toBe(4401))
    expect(a.received).toBe(0)
    expect(b.closeCode).toBeNull()
  })

  it('close after suspension', async () => {
    const { leaver, a, b } = await openRoom('suspended')
    await setUserStatus(testEnv, leaver.id, 'suspended')
    passCheckWindow()
    b.ws.send(edit('not for a'))
    await vi.waitFor(() => expect(a.closeCode).toBe(4401))
    expect(a.received).toBe(0)
  })

  it('keep a session that was opened after the sign-out', async () => {
    const { leaver, a, b, docId } = await openRoom('signed-in-again')
    await bumpSessionEpoch(testEnv, leaver.id)
    const again = await connect(leaver, docId, leaver.session_epoch + 1)
    passCheckWindow()
    b.ws.send(edit('for the new session'))
    await vi.waitFor(() => expect(again.received).toBe(1))
    await vi.waitFor(() => expect(a.closeCode).toBe(4401))
    expect(again.closeCode).toBeNull()
  })
})
