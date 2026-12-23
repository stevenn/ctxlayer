import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import * as Y from 'yjs'
import { CollabWSProvider, type CollabStatus } from './yjs-ws-provider'

class FakeSocket {
  static OPEN = 1
  static CONNECTING = 0
  static all: FakeSocket[] = []
  readyState = 0
  onopen?: () => void
  onclose?: (ev: { code: number }) => void
  send = vi.fn()
  close = vi.fn()
  addEventListener = vi.fn()
  constructor() {
    FakeSocket.all.push(this)
  }
  open() {
    this.readyState = 1
    this.onopen?.()
  }
  drop(code: number) {
    this.readyState = 3
    this.onclose?.({ code })
  }
}
const last = () => FakeSocket.all[FakeSocket.all.length - 1]!

const hasSession = vi.fn<() => Promise<boolean>>()
let provider: CollabWSProvider
let status: CollabStatus

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('WebSocket', FakeSocket)
  FakeSocket.all = []
  hasSession.mockReset().mockResolvedValue(true)
  provider = new CollabWSProvider('wss://x/collab/d', new Y.Doc(), hasSession)
  provider.onStatus((s) => {
    status = s
  })
  last().open()
})
afterEach(() => {
  provider.destroy()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('reconnects after an ordinary drop', async () => {
  last().drop(1006)
  expect(status).toBe('reconnecting')
  await vi.advanceTimersByTimeAsync(1_000)
  expect(FakeSocket.all).toHaveLength(2)
  last().open()
  expect(status).toBe('connected')
})

it('says so when the room ends the session, and reconnects after a new sign-in', async () => {
  hasSession.mockResolvedValue(false)
  last().drop(4401)
  expect(status).toBe('signed-out')
  await vi.advanceTimersByTimeAsync(60_000)
  expect(FakeSocket.all).toHaveLength(1)
  expect(status).toBe('signed-out')
  hasSession.mockResolvedValue(true)
  await vi.advanceTimersByTimeAsync(5_000)
  last().open()
  expect(status).toBe('connected')
})

it('notices an ended session when the connection had dropped for another reason', async () => {
  hasSession.mockResolvedValue(false)
  last().drop(1006)
  await vi.advanceTimersByTimeAsync(1_000)
  expect(status).toBe('signed-out')
})

it('keeps what it knew when the session cannot be checked', async () => {
  hasSession.mockRejectedValue(new Error('offline'))
  last().drop(1006)
  await vi.advanceTimersByTimeAsync(1_000)
  expect(FakeSocket.all).toHaveLength(2)
  last().drop(4401)
  await vi.advanceTimersByTimeAsync(20_000)
  expect(FakeSocket.all).toHaveLength(2)
  expect(status).toBe('signed-out')
})

it('stops checking once the editor is closed', async () => {
  last().drop(4401)
  provider.destroy()
  await vi.advanceTimersByTimeAsync(20_000)
  expect(hasSession).not.toHaveBeenCalled()
})
