import type { AppMessage } from '@ctxlayer/shared'
import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { usePageLink, type PageMark } from './use-page-link'

const quote = { text: 'the total', prefix: '', suffix: '' }
const marks: PageMark[] = [{ id: 't1', ...quote }]
const onSelect = vi.fn()
const onOpen = vi.fn()
const onData = vi.fn()

let page: MessagePort | null
const got: AppMessage[] = []
const postMessage = vi.fn((_hello: unknown, _origin: string, [port]: MessagePort[]) => {
  page = port ?? null
  if (page) page.onmessage = (e) => got.push(e.data)
})
function newFrame() {
  const frame = document.createElement('iframe')
  Object.defineProperty(frame, 'contentWindow', { value: { postMessage } })
  document.body.replaceChildren(frame, document.createElement('textarea'))
  frame.focus()
  return frame
}
/** Send as the page would, and wait until it has arrived. */
const send = (data: unknown) =>
  act(async () => {
    page?.postMessage(data)
    await new Promise((r) => setTimeout(r, 20))
  })
const active = (isActive: boolean) =>
  Object.defineProperty(navigator, 'userActivation', { value: { isActive }, configurable: true })

function link(select = true, comments = true) {
  const { result, rerender } = renderHook(
    ({ comments }) => usePageLink({ comments, marks, select, onSelect, onOpen, onData }),
    { initialProps: { comments } }
  )
  const frame = newFrame()
  act(() => result.current.connect(frame))
  return { result, frame, rerender }
}

beforeEach(() => {
  vi.clearAllMocks()
  got.length = 0
  active(true)
  onData.mockResolvedValue(null)
})

// jsdom closes the frames that are left, and these are not real ones.
afterEach(() => document.body.replaceChildren())

it('tells the page which texts to mark, and nothing else', async () => {
  const { result } = link()
  await send({ type: 'found', ids: ['t1'] })
  expect(postMessage.mock.calls[0]?.[0]).toEqual({ type: 'ctxlayer:connect', version: 2 })
  expect(got).toEqual([{ type: 'marks', marks, select: true }])
  expect(result.current.found).toEqual(['t1'])
})

it('passes on what the person selected or clicked', async () => {
  link()
  await send({ type: 'select', quote })
  expect(onSelect).toHaveBeenCalledWith(quote)
  await send({ type: 'open', id: 't1' })
  expect(onOpen).toHaveBeenCalledWith('t1')
  await send({ type: 'open', id: 'unknown' })
  expect(onOpen).toHaveBeenCalledTimes(1)
})

it('ignores a page that acts by itself, or when it may not', async () => {
  link(false)
  await send({ type: 'select', quote })
  active(false)
  await send({ type: 'open', id: 't1' })
  // The person is doing something, but in the app.
  active(true)
  document.querySelector('textarea')?.focus()
  await send({ type: 'open', id: 't1' })
  Object.defineProperty(navigator, 'userActivation', { value: undefined, configurable: true })
  document.querySelector('iframe')?.focus()
  await send({ type: 'open', id: 't1' })
  expect(onSelect).not.toHaveBeenCalled()
  expect(onOpen).not.toHaveBeenCalled()
})

it('ends the link at the first message that breaks the contract', async () => {
  for (const bad of [
    'text',
    { type: 'post', text: 'hi' },
    { type: 'select', quote: { ...quote, text: 'x'.repeat(1001) } },
    { type: 'select', quote: { ...quote, prefix: 'x'.repeat(33) } }
  ]) {
    const { result } = link()
    await send({ type: 'found', ids: [] })
    await send(bad)
    expect(result.current.found).toBeNull()
    await send({ type: 'select', quote })
  }
  expect(onSelect).not.toHaveBeenCalled()
})

it('does not connect again to a frame that loaded something else', async () => {
  const { result, frame } = link()
  act(() => result.current.connect(frame))
  await send({ type: 'select', quote })
  expect(postMessage).toHaveBeenCalledTimes(1)
  expect(onSelect).not.toHaveBeenCalled()
  act(() => result.current.connect(newFrame()))
  expect(postMessage).toHaveBeenCalledTimes(2)
})

it('ends the link on a flood, and when the person may no longer comment', async () => {
  const flooded = link()
  await act(async () => {
    for (let i = 0; i < 151; i++) page?.postMessage({ type: 'found', ids: [`${i}`] })
    await new Promise((r) => setTimeout(r, 50))
  })
  expect(flooded.result.current.found).toBeNull()

  const { result, rerender } = link()
  await send({ type: 'found', ids: ['t1'] })
  expect(result.current.found).toEqual(['t1'])
  rerender({ comments: false })
  expect(result.current.found).toBeNull()
  await send({ type: 'select', quote })
  expect(onSelect).not.toHaveBeenCalled()
})

it('gives someone who may not comment the data, and no word about comments', async () => {
  const { result } = link(true, false)
  await send({ type: 'data-load', n: 1 })
  await send({ type: 'select', quote })
  await send({ type: 'open', id: 't1' })
  await send({ type: 'found', ids: ['t1'] })
  expect(onSelect).not.toHaveBeenCalled()
  expect(onOpen).not.toHaveBeenCalled()
  expect(result.current.found).toBeNull()
  expect(got).toEqual([{ type: 'data-done', n: 1 }])
})

it('changes data only right after the person did something in the page', async () => {
  // Opened without a click in the app.
  active(false)
  link()
  await waitFor(() => expect(got).toHaveLength(1))
  got.length = 0
  const change = { type: 'data-change', n: 1, key: 'a', personal: false, json: '1' }
  active(false)
  await send(change)
  // Typing in the app is not doing something in the page.
  active(true)
  document.querySelector('textarea')?.focus()
  await send({ ...change, n: 2 })
  expect(onData).not.toHaveBeenCalled()
  document.querySelector('iframe')?.focus()
  onData.mockResolvedValue('full')
  await send({ ...change, n: 3 })
  expect(onData).toHaveBeenCalledTimes(1)
  expect(got).toEqual([
    { type: 'data-done', n: 1, error: 'needs_action' },
    { type: 'data-done', n: 2, error: 'needs_action' },
    { type: 'data-done', n: 3, error: 'full' }
  ])
})

it('ends the link when a change names something else than a key and a value', async () => {
  for (const bad of [
    { type: 'data-change', n: 1, key: '', personal: false, json: '1' },
    { type: 'data-change', n: 1, key: 'a', personal: false, json: 'x'.repeat(4097) },
    { type: 'data-change', n: 1, key: 'a', json: '1' }
  ]) {
    link()
    await send(bad)
    await send({ type: 'data-load', n: 2 })
  }
  expect(onData).not.toHaveBeenCalled()
})

it('does not take what was done in the app for something done in the page', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  try {
    const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))
    const deliver = (n: number) =>
      act(async () => {
        const change = { type: 'data-change', n, key: 'a', personal: false, json: '1' }
        page?.postMessage(change)
        await new Promise((r) => setImmediate(r))
        await new Promise((r) => setImmediate(r))
      })
    // Opened with a click in the app. The page has the focus, and asks at once.
    link()
    await deliver(1)
    await pass(4_000)
    expect(onData).not.toHaveBeenCalled()
    active(false)
    await pass(300)
    expect(onData).not.toHaveBeenCalled()

    // Again, but now the person also does something in the page: still active after 5 s.
    active(true)
    link()
    await deliver(2)
    await pass(4_900)
    expect(onData).not.toHaveBeenCalled()
    await pass(300)
    expect(onData).toHaveBeenCalledTimes(1)
    await deliver(3)
    expect(onData).toHaveBeenCalledTimes(2)
  } finally {
    vi.useRealTimers()
  }
})
