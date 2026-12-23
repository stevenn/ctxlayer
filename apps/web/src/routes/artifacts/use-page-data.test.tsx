import type { ArtifactData } from '@ctxlayer/shared'
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({ changeArtifactData: vi.fn(), fetchArtifactData: vi.fn() }))
vi.mock('../../lib/api', () => api)

import { ApiError } from '../../lib/api/core'
import { usePageData, type PageDataRequest } from './use-page-data'

const data = (version: string, canWrite = true): ArtifactData => ({
  entries: [],
  canWrite,
  version
})
const load: PageDataRequest = { type: 'data-load', n: 1 }
const save: PageDataRequest = { type: 'data-change', n: 2, key: 'a', personal: true, json: 'null' }
const onData = vi.fn()

function open(earlierVersion = false) {
  return renderHook((props) => usePageData({ artifactId: 'a1', onData, ...props }), {
    initialProps: { earlierVersion }
  })
}
type Hook = ReturnType<typeof open>['result']
const ask = (hook: Hook, request: PageDataRequest) => act(() => hook.current.handle(request))
const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers()
  api.fetchArtifactData.mockResolvedValue(data('1'))
  api.changeArtifactData.mockResolvedValue(undefined)
})
afterEach(() => vi.useRealTimers())

it('asks for nothing until the page does, then keeps it up to date', async () => {
  const { result, unmount } = open()
  await pass(30_000)
  // A change in the Share window does not make it a page with data.
  await act(() => result.current.refresh())
  expect(api.fetchArtifactData).not.toHaveBeenCalled()
  expect(result.current.used).toBeNull()

  expect(await ask(result, load)).toBeNull()
  expect(onData).toHaveBeenCalledWith(data('1'))
  expect(result.current.used).toEqual({ canWrite: true })
  api.fetchArtifactData.mockResolvedValue(null)
  await pass(10_000)
  expect(api.fetchArtifactData).toHaveBeenLastCalledWith('a1', '1')
  expect(onData).toHaveBeenCalledTimes(1)
  api.fetchArtifactData.mockResolvedValue(data('2', false))
  await pass(10_000)
  expect(onData).toHaveBeenLastCalledWith(data('2', false))
  expect(result.current.used).toEqual({ canWrite: false })

  // It has this already. A page that is loaded again does not.
  api.fetchArtifactData.mockResolvedValue(null)
  await ask(result, load)
  expect(onData).toHaveBeenCalledTimes(2)
  act(() => result.current.reset())
  expect(result.current.used).toBeNull()
  await ask(result, load)
  expect(onData).toHaveBeenCalledTimes(3)
  expect(result.current.used).toEqual({ canWrite: false })
  unmount()
  const calls = api.fetchArtifactData.mock.calls.length
  await pass(30_000)
  expect(api.fetchArtifactData).toHaveBeenCalledTimes(calls)
})

it('saves to this artifact, and gives the page the new data before the answer', async () => {
  const { result } = open()
  expect(await ask(result, save)).toBeNull()
  expect(api.changeArtifactData).toHaveBeenCalledWith('a1', {
    key: 'a',
    personal: true,
    value: null
  })
  expect(onData).toHaveBeenCalledTimes(1)
  const { json: _, ...remove } = save as Extract<PageDataRequest, { type: 'data-change' }>
  await ask(result, remove)
  expect(api.changeArtifactData).toHaveBeenLastCalledWith('a1', { key: 'a', personal: true })
})

it('reads but never changes from an earlier version', async () => {
  const { result } = open(true)
  expect(await ask(result, save)).toBe('earlier_version')
  expect(api.changeArtifactData).not.toHaveBeenCalled()
  await ask(result, load)
  expect(onData).toHaveBeenCalledWith(data('1', false))
})

it('gives the reason of a refusal, and nothing about other failures', async () => {
  const { result } = open()
  api.changeArtifactData.mockRejectedValueOnce(new ApiError(429, { error: 'rate_limited' }))
  expect(await ask(result, save)).toBe('rate_limited')
  api.changeArtifactData.mockRejectedValueOnce(new ApiError(500, { error: 'secret detail' }))
  expect(await ask(result, save)).toBe('unavailable')
  expect(await ask(result, { ...save, json: 'not json' })).toBe('unavailable')
  await pass(1_000)
  api.fetchArtifactData.mockRejectedValueOnce(new Error('offline'))
  expect(await ask(result, load)).toBe('unavailable')
})

it('says that a change is saved when only the reading after it fails', async () => {
  const { result } = open()
  await ask(result, load)
  api.fetchArtifactData.mockRejectedValueOnce(new Error('offline'))
  expect(await ask(result, save)).toBeNull()
  // What we have is old now, so the next question is not answered from it.
  api.fetchArtifactData.mockResolvedValue(data('2'))
  expect(await ask(result, load)).toBeNull()
  expect(onData).toHaveBeenLastCalledWith(data('2'))
})

it('does one thing at a time', async () => {
  const { result } = open()
  let finish = () => {}
  api.changeArtifactData.mockReturnValueOnce(new Promise<void>((r) => (finish = r)))
  const first = result.current.handle(save)
  const second = result.current.handle({ ...save, key: 'b' })
  await pass(0)
  expect(api.changeArtifactData).toHaveBeenCalledTimes(1)
  finish()
  await act(() => Promise.all([first, second]))
  expect(api.changeArtifactData).toHaveBeenCalledTimes(2)
})

it('does not let a page that keeps asking make requests or a queue without end', async () => {
  const { result } = open()
  await act(() => Promise.all(Array.from({ length: 50 }, () => result.current.handle(load))))
  expect(api.fetchArtifactData).toHaveBeenCalledTimes(1)
  expect(onData).toHaveBeenCalledTimes(1)

  let finish = () => {}
  api.changeArtifactData.mockReturnValue(new Promise<void>((r) => (finish = r)))
  const asked = Array.from({ length: 61 }, () => result.current.handle(save))
  expect(await asked[60]).toBe('rate_limited')
  finish()
  await act(() => Promise.all(asked))
  expect(api.changeArtifactData).toHaveBeenCalledTimes(60)
})
