import { PageMessage, type AppMessage, type ArtifactQuote } from '@ctxlayer/shared'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
// The worker adds this to a page. It is tested here because it needs a DOM.
import { withPageScript } from '../../../../worker/src/artifacts/page-policy'

const LIMITS = { version: 1, quoteMax: 1000, contextMax: 32 }

/** Run the script as a page gets it: from its text, with nothing around it. */
function serve(body: string) {
  document.body.innerHTML = body
  const added = new TextDecoder().decode(withPageScript(new Uint8Array()))
  const source = added.match(/^\n<script>([\s\S]*)<\/script>$/)?.[1]
  if (!source || source.includes('</script')) throw new Error('not one script element')
  new Function(source)()
}

const sent: PageMessage[] = []
let port: { onmessage?: (e: { data: AppMessage }) => void; postMessage: (m: unknown) => void }
function connect(over: object = {}) {
  port = { postMessage: (m) => sent.push(PageMessage.parse(m)) }
  const event = new Event('message')
  Object.assign(event, {
    data: { type: 'ctxlayer:connect', version: LIMITS.version },
    source: window,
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

it('does nothing until the viewer connects', () => {
  serve('<p>Hello</p>')
  connect({ source: null })
  connect({ data: { type: 'ctxlayer:connect', version: 99 } })
  connect({ data: 'something else' })
  expect(port.onmessage).toBeUndefined()
  expect(document.querySelector('style')).toBeNull()
  connect()
  expect(port.onmessage).toBeDefined()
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

it('does not change the content of the page', () => {
  serve('<p>Some text</p>')
  connect()
  found(mark('t', 'Some text'))
  tell({ type: 'focus', id: 't' })
  expect(document.body.innerHTML).toBe('<p>Some text</p>')
  expect(Element.prototype.scrollIntoView).toHaveBeenCalled()
})
