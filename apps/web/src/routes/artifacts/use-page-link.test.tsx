import type { AppMessage } from '@ctxlayer/shared'
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { usePageLink, type PageMark } from './use-page-link'

const quote = { text: 'the total', prefix: '', suffix: '' }
const marks: PageMark[] = [{ id: 't1', ...quote }]
const onSelect = vi.fn()
const onOpen = vi.fn()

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

function link(select = true) {
  const { result, rerender } = renderHook(
    ({ enabled }) => usePageLink({ enabled, marks, select, onSelect, onOpen }),
    { initialProps: { enabled: true } }
  )
  const frame = newFrame()
  act(() => result.current.connect(frame))
  return { result, frame, rerender }
}

beforeEach(() => {
  vi.clearAllMocks()
  got.length = 0
  active(true)
})

// jsdom closes the frames that are left, and these are not real ones.
afterEach(() => document.body.replaceChildren())

it('tells the page which texts to mark, and nothing else', async () => {
  const { result } = link()
  await send({ type: 'found', ids: ['t1'] })
  expect(postMessage.mock.calls[0]?.[0]).toEqual({ type: 'ctxlayer:connect', version: 1 })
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
    for (let i = 0; i < 101; i++) page?.postMessage({ type: 'found', ids: [`${i}`] })
    await new Promise((r) => setTimeout(r, 50))
  })
  expect(flooded.result.current.found).toBeNull()

  const { result, rerender } = link()
  await send({ type: 'found', ids: ['t1'] })
  expect(result.current.found).toEqual(['t1'])
  rerender({ enabled: false })
  expect(result.current.found).toBeNull()
  await send({ type: 'select', quote })
  expect(onSelect).not.toHaveBeenCalled()
})
