/**
 * The script that ctxlayer adds to every artifact page (`withPageScript` in
 * page-policy.ts), so that a person can comment on a piece of its text, and so that
 * the page can keep shared data (`window.ctxlayer.data`).
 *
 * It waits until the viewer connects. For someone who may comment, it then marks the texts it is given, offers a "Comment" button on
 * selected text, and reports clicks on both. It never gets a comment or who is
 * looking: the page's own script runs next to it and could read them.
 *
 * It leaves the page's content alone: marks are drawn with the CSS Custom Highlight
 * API, and the button is outside `body`.
 *
 * The function is sent as source text. It must not use anything outside itself.
 *
 * It shares its globals with the page, and runs last: a page with `const parent = …` or
 * `class Node {}` replaces those names here too. So take names a page is likely to use
 * from `window` or `document`, or avoid them. `top` cannot be replaced, and is the
 * viewer: only the app may frame a page, and nothing may frame the app.
 *
 * @param {{ version: number, quoteMax: number, contextMax: number, valueMax: number,
 *   keyMax: number, changesPerMinute: number, standalone: boolean }} limits
 */
export function pageScript(limits) {
  // A page that was published with a copy of this script in it, as a saved page has.
  // Two would both answer the viewer. A page's own stand-in is writable, and replaced.
  if (Object.getOwnPropertyDescriptor(window, 'ctxlayer')?.writable === false) return

  // Past this, a page is data. Searching it all would make it slow.
  const MAX_TEXT = 500_000
  const SKIP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'TEXTAREA', 'SELECT', 'IFRAME'])
  // A shorter text needs some of its surroundings to match, or "the" would be
  // found in any version.
  const DISTINCT_LENGTH = 32
  const MIN_CONTEXT = 8

  /** @type {MessagePort | null} */
  let port = null
  let marks = []
  let canSelect = false
  let focused = ''
  /** @type {Map<string, Range>} */
  let placed = new Map()

  window.addEventListener('message', (e) => {
    if (port || e.source !== top || e.data?.type !== 'ctxlayer:connect') return
    if (e.data.version !== limits.version || !e.ports[0]) return
    port = e.ports[0]
    port.onmessage = (m) => receive(m.data)
    for (const message of waitingData.splice(0)) port.postMessage(message)
  })

  // ----- shared data: window.ctxlayer.data ----------------------------------

  const ERRORS = {
    not_allowed: 'You can see this data but not change it.',
    too_large: 'This value is too large or too deep.',
    full: 'This page cannot hold more entries.',
    rate_limited: 'Too many changes. Try again in a minute.',
    needs_action: 'Data is saved only right after a click or key press in the page.',
    earlier_version: 'This is an earlier version of the page. It cannot change data.',
    unavailable: 'The data of this page is not available.'
  }
  const failure = (code) => Object.assign(new Error(ERRORS[code] ?? code), { code })

  // Asked for before the viewer connected.
  const waitingData = []
  const requests = new Map()
  const listeners = new Set()
  let requestCount = 0
  let data = null
  let loading = null
  let changeTimes = []

  function ask(message) {
    // Opened outside the viewer: nobody will answer.
    if (top === window || limits.standalone) return Promise.reject(failure('unavailable'))
    const n = ++requestCount
    return new Promise((resolve, reject) => {
      requests.set(n, { resolve, reject })
      if (port) port.postMessage({ ...message, n })
      else waitingData.push({ ...message, n })
    })
  }

  // A copy each time, so that a page that changes what it got does not confuse itself.
  const snapshot = () => structuredClone({ entries: data.entries, canWrite: data.canWrite })

  function receiveData(message) {
    if (message.type === 'data') {
      const same = data?.version === message.version
      data = message
      if (same) return
      for (const listener of listeners) {
        // One that fails must not stop the others, or our own work.
        try {
          listener(snapshot())
        } catch (e) {
          reportError(e)
        }
      }
      return
    }
    const request = requests.get(message.n)
    requests.delete(message.n)
    if (message.error) request?.reject(failure(message.error))
    else request?.resolve()
  }

  async function change(key, options, json) {
    if (typeof key !== 'string' || !key || key.length > limits.keyMax) {
      throw new TypeError(`A key is a text of 1 to ${limits.keyMax} characters.`)
    }
    if (json && new TextEncoder().encode(json).length > limits.valueMax) throw failure('too_large')
    // The viewer hangs up on a page that floods it.
    changeTimes = changeTimes.filter((t) => t > Date.now() - 60_000)
    if (changeTimes.length >= limits.changesPerMinute) throw failure('rate_limited')
    changeTimes.push(Date.now())
    await ask({ type: 'data-change', key, personal: options?.personal === true, json })
  }

  const api = Object.freeze({
    /** `{ entries, canWrite }` */
    load() {
      loading ??= ask({ type: 'data-load' })
        .then(snapshot)
        .finally(() => {
          loading = null
        })
      return loading
    },
    async set(key, value, options) {
      const json = JSON.stringify(value)
      if (json === undefined) throw new TypeError('A value must be JSON. Use remove() to remove.')
      await change(key, options, json)
    },
    remove: (key, options) => change(key, options, undefined),
    /** Returns a function that stops it. */
    onChange(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    }
  })
  // Writable is named, or a page's own stand-in would keep it (see the top).
  Object.defineProperty(window, 'ctxlayer', {
    value: Object.freeze({ data: api }),
    writable: false
  })

  function receive(message) {
    if (message.type === 'data' || message.type === 'data-done') {
      receiveData(message)
    } else if (message.type === 'marks') {
      if (!started) start()
      marks = message.marks
      canSelect = message.select
      if (!marks.some((m) => m.id === focused)) focused = ''
      place()
      offer()
    } else if (message.type === 'focus') {
      focused = message.id
      draw()
      const at = placed.get(focused)?.startContainer.parentElement
      at?.scrollIntoView({ block: 'center', behavior: 'smooth' })
    }
  }

  let started = false
  function start() {
    started = true
    const style = document.createElement('style')
    style.textContent =
      '::highlight(ctxlayer-comment){background-color:rgb(243 128 32/.28)}' +
      '::highlight(ctxlayer-focus){background-color:rgb(243 128 32/.6)}'
    document.head.append(style)
    document.addEventListener('click', openMark)
    for (const type of ['selectionchange', 'scroll', 'resize']) {
      window.addEventListener(type, offerSoon, { capture: true, passive: true })
    }
    // A page that draws itself, or changes while it is open.
    let waiting = false
    let cost = 0
    new MutationObserver(() => {
      if (waiting || marks.length === 0) return
      waiting = true
      setTimeout(
        () => {
          waiting = false
          const started = Date.now()
          place()
          cost = Date.now() - started
        },
        Math.max(500, cost * 20)
      )
    }).observe(document.body, { childList: true, subtree: true, characterData: true })
  }

  // ----- the text of the page ----------------------------------------------

  /**
   * The page as one string with single spaces, and for each character where it is.
   * Two blocks have a space between them, so table cells do not run together.
   */
  function readText() {
    let text = ''
    // Kept apart: reading it from a string that is being built is slow on a large page.
    let last = ' '
    const nodes = []
    const offsets = []
    const blocks = new Map()
    const blockOf = (el) => {
      if (!el || el === document.body) return el
      let block = blocks.get(el)
      if (block === undefined) {
        const inline = /^(inline|contents)/.test(getComputedStyle(el).display)
        block = inline ? blockOf(el.parentElement) : el
        blocks.set(el, block)
      }
      return block
    }
    const space = (node, offset) => {
      if (last === ' ') return
      last = ' '
      text += last
      nodes.push(node)
      offsets.push(offset)
    }
    const walker = document.createTreeWalker(
      document.body,
      // NodeFilter.SHOW_ELEMENT | SHOW_TEXT, then FILTER_REJECT or FILTER_ACCEPT.
      1 | 4,
      (n) => (SKIP.has(n.nodeName) ? 2 : 1)
    )
    let lastBlock = null
    while (walker.nextNode() && text.length < MAX_TEXT) {
      const node = walker.currentNode
      // Not a text node.
      if (node.nodeType !== 3) {
        if (node.nodeName === 'BR') space(null, 0)
        continue
      }
      const block = blockOf(node.parentElement)
      if (block !== lastBlock) space(null, 0)
      lastBlock = block
      const value = node.nodeValue
      for (let i = 0; i < value.length && text.length < MAX_TEXT; i++) {
        if (/\s/.test(value[i])) {
          space(node, i)
        } else {
          last = value[i]
          text += last
          nodes.push(node)
          offsets.push(i)
        }
      }
    }
    return { text, nodes, offsets }
  }

  /** Half a character at a cut would not survive being stored. */
  const whole = (s) => s.replace(/^[\uDC00-\uDFFF]/, '').replace(/[\uD800-\uDBFF]$/, '')

  /** The selected text with its surroundings, or null. */
  function quoteOf(range) {
    const { text, nodes, offsets } = readText()
    let from = -1
    let to = -1
    let node = null
    let low = 0
    let high = 0
    for (let i = 0; i < text.length; i++) {
      if (!nodes[i]) continue
      if (nodes[i] !== node) {
        node = nodes[i]
        const inside = range.intersectsNode(node)
        low = node === range.startContainer ? range.startOffset : 0
        high = !inside ? 0 : node === range.endContainer ? range.endOffset : Infinity
      }
      if (offsets[i] < low || offsets[i] >= high || text[i] === ' ') continue
      if (from < 0) from = i
      to = i + 1
    }
    if (from < 0) return null
    to = Math.min(to, from + limits.quoteMax)
    return {
      text: whole(text.slice(from, to)).trim(),
      prefix: whole(text.slice(Math.max(0, from - limits.contextMax), from)),
      suffix: whole(text.slice(to, to + limits.contextMax))
    }
  }

  /** Where a quote is now, or -1. Of equal texts, the one with the same surroundings. */
  function find(text, quote) {
    let best = -1
    let bestScore = -1
    let at = text.indexOf(quote.text)
    for (let tries = 0; at >= 0 && tries < 2000; tries++) {
      let score = 0
      const { prefix, suffix } = quote
      for (let i = 1; i <= prefix.length && prefix.at(-i) === text[at - i]; i++) score++
      const end = at + quote.text.length
      for (let i = 0; i < suffix.length && suffix[i] === text[end + i]; i++) score++
      if (score > bestScore) {
        best = at
        bestScore = score
      }
      at = text.indexOf(quote.text, at + 1)
    }
    const needed = Math.min(MIN_CONTEXT, quote.prefix.length + quote.suffix.length)
    return quote.text.length >= DISTINCT_LENGTH || bestScore >= needed ? best : -1
  }

  // ----- marks -------------------------------------------------------------

  function place() {
    placed = new Map()
    if (marks.length > 0) {
      const { text, nodes, offsets } = readText()
      for (const mark of marks) {
        const from = find(text, mark)
        if (from < 0) continue
        const last = from + mark.text.length - 1
        const range = document.createRange()
        range.setStart(nodes[from], offsets[from])
        range.setEnd(nodes[last], offsets[last] + 1)
        placed.set(mark.id, range)
      }
    }
    draw()
    port.postMessage({ type: 'found', ids: [...placed.keys()] })
  }

  function draw() {
    // An older browser shows no marks. The comments still work.
    const { CSS, Highlight } = window
    if (!CSS?.highlights) return
    const others = [...placed].filter(([id]) => id !== focused).map(([, range]) => range)
    const one = placed.get(focused)
    CSS.highlights.set('ctxlayer-comment', new Highlight(...others))
    CSS.highlights.set('ctxlayer-focus', new Highlight(...(one ? [one] : [])))
  }

  function openMark(e) {
    if (!document.getSelection().isCollapsed) return
    // A marked link or button keeps doing what it does.
    if (e.target.closest?.('a,button,input,label,select,summary,textarea')) return
    for (const [id, range] of placed) {
      // Something of the page may lie over the text, such as a dialog.
      if (!range.intersectsNode(e.target)) continue
      for (const r of range.getClientRects()) {
        const hit =
          e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom
        if (!hit) continue
        focused = id
        draw()
        port.postMessage({ type: 'open', id })
        return
      }
    }
  }

  // ----- commenting on selected text ---------------------------------------

  /** @type {HTMLElement | null} */
  let host = null
  let timer = 0

  function offerSoon() {
    clearTimeout(timer)
    timer = setTimeout(offer, 150)
  }

  /** Show the button under the selection, or take it away. */
  function offer() {
    host?.remove()
    host = null
    const selection = document.getSelection()
    if (!canSelect || !selection?.rangeCount || !selection.toString().trim()) return
    const range = selection.getRangeAt(0)
    if (!document.body.contains(range.commonAncestorContainer)) return
    const box = [...range.getClientRects()].findLast((r) => r.width > 0)
    if (!box || box.bottom < 0 || box.top > window.innerHeight) return

    host = document.createElement('div')
    const button = document.createElement('button')
    button.type = 'button'
    button.textContent = 'Comment'
    const left = Math.max(8, Math.min(box.right - 40, window.innerWidth - 104))
    const top = Math.max(8, Math.min(box.bottom + 8, window.innerHeight - 44))
    host.style.cssText = `all:initial;position:fixed;z-index:2147483647;left:${left}px;top:${top}px`
    button.style.cssText =
      'all:initial;box-sizing:border-box;cursor:pointer;padding:8px 14px;border-radius:8px;' +
      'background:#1a1d24;color:#fff;font:500 13px/18px system-ui,sans-serif;' +
      'border:1px solid rgb(255 255 255/.25);box-shadow:0 4px 14px rgb(0 0 0/.3)'
    // Pressing it must not clear the selection. The viewer listens only while the
    // page has the focus, which a selection made by touch may not have given it.
    button.addEventListener('pointerdown', (e) => {
      e.preventDefault()
      window.focus()
    })
    button.addEventListener('click', (e) => {
      e.stopPropagation()
      const quote = quoteOf(range)
      if (quote?.text) port.postMessage({ type: 'select', quote })
      selection.removeAllRanges()
      offer()
    })
    // Closed, so the page's styles do not reach the button.
    host.attachShadow({ mode: 'closed' }).append(button)
    document.documentElement.append(host)
  }
}
