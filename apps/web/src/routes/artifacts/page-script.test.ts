import {
  PAGE_LINK_VERSION,
  PageMessage,
  type AppMessage,
  type ArtifactDataEntry,
  type ArtifactQuote
} from '@ctxlayer/shared'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
// The worker adds this to a page. It is tested here because it needs a DOM.
import { withPageScript } from '../../../../worker/src/artifacts/page-policy'

/** Run the script as a page gets it: from its text, with nothing around it. */
function serve(body: string, top: unknown = viewer) {
  document.body.innerHTML = body
  const added = new TextDecoder().decode(withPageScript(new Uint8Array()))
  const source = added.match(/^\n<script>([\s\S]*)<\/script>$/)?.[1]
  if (!source || source.includes('</script')) throw new Error('not one script element')
  // The viewer has the page in a frame. `top` cannot be stubbed.
  new Function('top', source)(top)
}

const viewer = {}
const sent: PageMessage[] = []
let port: { onmessage?: (e: { data: AppMessage }) => void; postMessage: (m: unknown) => void }
function connect(over: object = {}) {
  port = { postMessage: (m) => sent.push(PageMessage.parse(m)) }
  const event = new Event('message')
  Object.assign(event, {
    data: { type: 'ctxlayer:connect', version: PAGE_LINK_VERSION },
    source: viewer,
    ports: [port],
    ...over
  })
  window.dispatchEvent(event)
}
const tell = (data: AppMessage) => port.onmessage?.({ data })
const mark = (id: string, text: string, prefix = '', suffix = '') => ({ id, text, prefix, suffix })
const found = (...marks: ReturnType<typeof mark>[]) => {
  tell({ type: 'marks', marks, select: true })
  const last = sent.at(-1)
  return last?.type === 'found' ? last.ids : null
}

/** Select from one text to another, and press the button that appears. */
function selectAndComment(from: [Node, number], to: [Node, number]): ArtifactQuote | null {
  const range = document.createRange()
  range.setStart(...from)
  range.setEnd(...to)
  getSelection()?.removeAllRanges()
  getSelection()?.addRange(range)
  tell({ type: 'marks', marks: [], select: true })
  roots.at(-1)?.querySelector('button')?.click()
  const last = sent.at(-1)
  return last?.type === 'select' ? last.quote : null
}

const highlights = new Map<string, Range[]>()
const roots: ShadowRoot[] = []
const text = (selector: string) => document.querySelector(selector)?.firstChild as Text
const listeners: [string, EventListenerOrEventListenerObject][] = []

beforeEach(() => {
  sent.length = 0
  roots.length = 0
  highlights.clear()
  vi.stubGlobal('CSS', { highlights })
  vi.stubGlobal(
    'Highlight',
    class extends Array<Range> {
      constructor(...ranges: Range[]) {
        super()
        this.push(...ranges)
      }
    }
  )
  // What jsdom has no layout for.
  const box = { left: 10, right: 90, top: 10, bottom: 30, width: 80 }
  Range.prototype.getClientRects = () => [box] as unknown as DOMRectList
  Element.prototype.scrollIntoView = vi.fn()
  const attach = Element.prototype.attachShadow
  vi.spyOn(Element.prototype, 'attachShadow').mockImplementation(function (this: Element, init) {
    const root = attach.call(this, init)
    roots.push(root)
    return root
  })
  Reflect.deleteProperty(window, 'ctxlayer')
  const define = Object.defineProperty
  vi.spyOn(Object, 'defineProperty').mockImplementation((target, key, how) =>
    define(target, key, key === 'ctxlayer' ? { ...how, configurable: true } : how)
  )
  // Each test starts its own copy of the script.
  const add = window.addEventListener.bind(window)
  vi.spyOn(window, 'addEventListener').mockImplementation(
    (type: string, fn: EventListenerOrEventListenerObject) => {
      listeners.push([type, fn])
      add(type, fn, true)
    }
  )
})
afterEach(() => {
  for (const [type, fn] of listeners.splice(0)) window.removeEventListener(type, fn, true)
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('does nothing until the viewer connects, nor to comment before it is told to', () => {
  serve('<p>Hello</p>')
  connect({ source: null })
  connect({ data: { type: 'ctxlayer:connect', version: 99 } })
  connect({ data: 'something else' })
  expect(port.onmessage).toBeUndefined()
  expect(document.querySelector('style')).toBeNull()
  connect()
  expect(port.onmessage).toBeDefined()
  expect(document.querySelector('style')).toBeNull()
  found()
  expect(document.querySelector('style')).not.toBeNull()
})

it('quotes the selection as it reads, with its surroundings', () => {
  serve(
    '<table><tr><td>May</td><td id="a">120</td></tr><tr><td id="b">June  <b>high</b></td></tr></table><p>End'
  )
  connect()
  expect(selectAndComment([text('#a'), 1], [text('b'), 2])).toEqual({
    text: '20 June hi',
    prefix: 'May 1',
    suffix: 'gh End'
  })
})

it('leaves scripts, styles and form text out, and keeps line breaks apart', () => {
  serve('<p id="p">one<br>two<script>x</script><style>y</style><textarea>z</textarea></p>')
  connect()
  const p = document.querySelector('#p') as Node
  expect(selectAndComment([p, 0], [p, p.childNodes.length])?.text).toBe('one two')
})

it('offers nothing when the viewer does not want a comment', () => {
  serve('<p>Hello there</p>')
  connect()
  getSelection()?.selectAllChildren(document.body)
  tell({ type: 'marks', marks: [], select: false })
  expect(roots).toEqual([])
})

it('cuts a long selection without breaking a character', () => {
  serve(`<p>${'a'.repeat(999)}😀${'b'.repeat(50)}</p>`)
  connect()
  const quote = selectAndComment([text('p'), 0], [text('p'), 1051])
  expect(quote?.text).toBe('a'.repeat(999))
  // Throws on half a character.
  encodeURIComponent(quote?.suffix ?? '')
  expect(quote?.suffix).toMatch(/^b+$/)
})

it('finds a text again after the page changed around it', () => {
  serve('<h1>New heading</h1><p>In May the <em>total</em> was 120.</p>')
  connect()
  expect(
    found(
      mark('kept', 'the total was', 'In May ', ' 90.'),
      mark('gone', 'the average was', 'In May ', ' 90.')
    )
  ).toEqual(['kept'])
  expect(highlights.get('ctxlayer-comment')?.map(String)).toEqual(['the total was'])
})

it('tells equal texts apart by what is around them', () => {
  serve('<p>May: 120 orders</p><p>June: 120 orders</p>')
  connect()
  expect(found(mark('june', '120', 'May: 90 orders June: ', ' orders'))).toEqual(['june'])
  const [range] = highlights.get('ctxlayer-comment') ?? []
  expect(range?.startContainer.nodeValue).toBe('June: 120 orders')
  // The same short word in a different place is not the same text.
  expect(found(mark('other', '120', 'visitors in total: ', ' people'))).toEqual([])
})

it('follows a page that draws itself later', async () => {
  serve('<div id="app"></div>')
  connect()
  expect(found(mark('t', 'Drawn later'))).toEqual([])
  const app = document.querySelector('#app') as HTMLElement
  app.textContent = 'Drawn later'
  await vi.waitFor(() => expect(sent.at(-1)).toEqual({ type: 'found', ids: ['t'] }), 2000)
})

it('opens a mark on a click, but not under a link', () => {
  serve('<p>Some text</p><a href="#x">link</a>')
  connect()
  found(mark('t', 'Some text'))
  const click = (selector: string, x: number) =>
    document
      .querySelector(selector)
      ?.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: x, clientY: 20 }))
  getSelection()?.removeAllRanges()
  click('a', 20)
  click('p', 500)
  expect(sent.at(-1)?.type).toBe('found')
  click('p', 20)
  expect(sent.at(-1)).toEqual({ type: 'open', id: 't' })
  expect(highlights.get('ctxlayer-focus')).toHaveLength(1)
})

it('does not open a mark under something that lies over it', () => {
  serve('<p>Some text</p><dialog open>Sure?</dialog>')
  connect()
  found(mark('t', 'Some text'))
  getSelection()?.removeAllRanges()
  document
    .querySelector('dialog')
    ?.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 20, clientY: 20 }))
  expect(sent.at(-1)?.type).toBe('found')
})

it('works in a page that uses the names of browser globals', async () => {
  for (const name of ['parent', 'Node', 'NodeFilter', 'performance', 'getSelection']) {
    vi.stubGlobal(name, 'of the page')
  }
  serve('<p>Some text</p>')
  connect()
  expect(found(mark('t', 'Some text'))).toEqual(['t'])
  const p = text('p')
  const range = document.createRange()
  range.selectNodeContents(p)
  document.getSelection()?.removeAllRanges()
  document.getSelection()?.addRange(range)
  tell({ type: 'marks', marks: [], select: true })
  const button = roots.at(-1)?.querySelector('button')
  button?.dispatchEvent(new Event('pointerdown'))
  button?.click()
  expect(sent.at(-1)).toMatchObject({ type: 'select', quote: { text: 'Some text' } })
  const loaded = api().load()
  tellData('1')
  tell({ type: 'data-done', n: lastN() })
  expect((await loaded).canWrite).toBe(true)
})

it('runs once in a page that has a copy of it, and replaces a stand-in', async () => {
  Object.assign(window, { ctxlayer: { data: 'stand-in' } })
  serve('<p>x</p>')
  const first = api()
  expect(first.load).toBeDefined()
  serve('<p>x</p>')
  expect(api()).toBe(first)
  connect()
  const saved = first.set('a', 1)
  expect(sent).toHaveLength(1)
  tell({ type: 'data-done', n: 1 })
  await saved
})

it('does not change the content of the page', () => {
  serve('<p>Some text</p>')
  connect()
  found(mark('t', 'Some text'))
  tell({ type: 'focus', id: 't' })
  expect(document.body.innerHTML).toBe('<p>Some text</p>')
  expect(Element.prototype.scrollIntoView).toHaveBeenCalled()
})

// ----- shared data ---------------------------------------------------------

interface PageApi {
  load: () => Promise<{ entries: ArtifactDataEntry[]; canWrite: boolean }>
  set: (key: unknown, value: unknown, options?: object) => Promise<void>
  remove: (key: string, options?: object) => Promise<void>
  onChange: (fn: (data: unknown) => void) => () => void
}
const api = () => (window as unknown as { ctxlayer: { data: PageApi } }).ctxlayer.data
const entry: ArtifactDataEntry = {
  key: 'a',
  value: { n: 1 },
  personal: false,
  mine: false,
  by: 'Ben',
  viaAgent: false,
  updatedAt: 1
}
const tellData = (version: string, entries = [entry]) =>
  tell({ type: 'data', entries, canWrite: true, version })
const lastN = () => (sent.at(-1) as { n: number }).n

it('loads data, also when the page asks before the viewer connected', async () => {
  serve('<p>x</p>')
  const first = api().load()
  const second = api().load()
  connect()
  expect(sent).toEqual([{ type: 'data-load', n: 1 }])
  tellData('1')
  tell({ type: 'data-done', n: 1 })
  expect(await first).toEqual({ entries: [entry], canWrite: true })
  expect(await second).toEqual({ entries: [entry], canWrite: true })
})

it('saves and removes, and says why when it was refused', async () => {
  serve('<p>x</p>')
  connect()
  const saved = api().set('vote', { yes: true }, { personal: true })
  const json = '{"yes":true}'
  expect(sent.at(-1)).toEqual({ type: 'data-change', n: 1, key: 'vote', personal: true, json })
  tell({ type: 'data-done', n: 1 })
  await saved
  const removed = api().remove('vote')
  expect(sent.at(-1)).toEqual({ type: 'data-change', n: 2, key: 'vote', personal: false })
  tell({ type: 'data-done', n: 2, error: 'needs_action' })
  await expect(removed).rejects.toMatchObject({ code: 'needs_action' })
})

it('keeps what would end the link from being sent', async () => {
  serve('<p>x</p>')
  connect()
  await expect(api().set('', 1)).rejects.toThrow('A key is')
  await expect(api().set(7, 1)).rejects.toThrow('A key is')
  await expect(api().set('a', undefined)).rejects.toThrow('JSON')
  await expect(api().set('a', '€'.repeat(2000))).rejects.toMatchObject({ code: 'too_large' })
  expect(sent).toEqual([])
  const many = Array.from({ length: 61 }, () => api().set('a', 1))
  for (const p of many) p.catch(() => {})
  await expect(many[60]).rejects.toMatchObject({ code: 'rate_limited' })
  expect(sent).toHaveLength(60)
})

it('tells every listener about a change once, with a copy', async () => {
  vi.stubGlobal('reportError', vi.fn())
  serve('<p>x</p>')
  connect()
  const seen = vi.fn((data) => {
    data.entries.length = 0
  })
  api().onChange(() => {
    throw new Error('broken listener')
  })
  const stop = api().onChange(seen)
  tellData('1')
  tellData('1')
  expect(seen).toHaveBeenCalledTimes(1)
  const loaded = api().load()
  tell({ type: 'data-done', n: lastN() })
  expect((await loaded).entries).toHaveLength(1)
  stop()
  tellData('2')
  expect(seen).toHaveBeenCalledTimes(1)
})

it('answers at once when the page is not in the viewer', async () => {
  serve('<p>x</p>', window)
  await expect(api().load()).rejects.toMatchObject({ code: 'unavailable' })
})

it('tells a page outside the viewer at once that it has no data', async () => {
  const added = new TextDecoder().decode(withPageScript(new Uint8Array(), { standalone: true }))
  const source = added.match(/^\n<script>([\s\S]*)<\/script>$/)?.[1] ?? ''
  // In the frame for visitors, `top` is not the page itself either.
  new Function('top', source)(viewer)
  const { data } = (window as unknown as { ctxlayer: { data: { load(): Promise<unknown> } } })
    .ctxlayer
  await expect(data.load()).rejects.toMatchObject({ code: 'unavailable' })
})
