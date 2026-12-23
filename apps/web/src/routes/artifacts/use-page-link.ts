import { useCallback, useEffect, useRef, useState } from 'react'
import {
  PAGE_LINK_VERSION,
  PageMessage,
  type AppMessage,
  type ArtifactData,
  type ArtifactQuote,
  type PageConnect,
  type PageDataError
} from '@ctxlayer/shared'
import type { PageDataRequest } from './use-page-data'

// Our script answers each `marks`, reports at most twice a second, and sends at most
// 60 changes of data a minute.
const FLOOD = { messages: 150, ms: 10_000 }

// How long a browser counts a click or key press as recent: 5 s in Chromium and Firefox,
// less in Safari.
const ACTIVATION_MS = 5_000
// What makes the browser count one.
const INPUTS = ['pointerdown', 'mousedown', 'pointerup', 'touchend', 'keydown'] as const

export type PageMark = { id: string } & ArtifactQuote

/**
 * The viewer's end of the link with a hosted page (artifact-page-link.ts in shared).
 *
 * The page is untrusted, so: it hears only which texts to mark, when the person may
 * comment, and the data it asked for; what it sends is parsed, and the first message
 * that breaks the contract ends the link, as does a flood; and it can open something
 * here or change data only right after the person did something, while the page has
 * the focus. A page can give itself the focus, so before it changes data, a click or
 * key press in the app has to be too long ago to be the one that counts.
 */
export function usePageLink({
  comments,
  marks,
  select,
  onSelect,
  onOpen,
  onData
}: {
  /** The person may comment. If not, the page hears nothing about comments. */
  comments: boolean
  marks: PageMark[]
  /** Offer to comment on selected text. */
  select: boolean
  onSelect: (quote: ArtifactQuote) => void
  onOpen: (id: string) => void
  /** What the page asks of its data. Null when it is done, else why not. */
  onData: (request: PageDataRequest) => Promise<PageDataError | null>
}) {
  const port = useRef<MessagePort | null>(null)
  const frame = useRef<HTMLIFrameElement | null>(null)
  // The marks that are on the page. Null while there is no page to ask.
  const [found, setFound] = useState<string[] | null>(null)
  const had = useRef(comments)
  const recent = useRef({ since: 0, count: 0 })
  const latest = useRef({ comments, marks, select, onSelect, onOpen, onData })
  latest.current = { comments, marks, select, onSelect, onOpen, onData }

  const post = (message: AppMessage) => port.current?.postMessage(message)
  const sendMarks = () => {
    const { comments, marks, select } = latest.current
    if (comments) post({ type: 'marks', marks, select })
  }

  const disconnect = useCallback(() => {
    port.current?.close()
    port.current = null
    setFound(null)
  }, [])
  useEffect(() => disconnect, [disconnect])
  useEffect(() => {
    // The page still has the marks and the button, so it has to be loaded again.
    if (had.current && !comments) disconnect()
    had.current = comments
  }, [comments, disconnect])

  // The last time the person did something in the app. The click that opened this viewer
  // came before our listeners.
  const appInput = useRef(navigator.userActivation?.isActive ? performance.now() : -ACTIVATION_MS)
  useEffect(() => {
    const note = (e: Event) => {
      if (e.isTrusted) appInput.current = performance.now()
    }
    for (const type of INPUTS) window.addEventListener(type, note, true)
    return () => {
      for (const type of INPUTS) window.removeEventListener(type, note, true)
    }
  }, [])

  /** Wait until something done in the app no longer counts as recent. */
  async function appInputIsOver() {
    // Not active at all: over already.
    while (navigator.userActivation?.isActive) {
      const left = appInput.current + ACTIVATION_MS + 100 - performance.now()
      if (left <= 0) return
      await new Promise((r) => setTimeout(r, Math.min(left, 200)))
    }
  }

  /** Whether the person just did something in the page. */
  const acted = () =>
    !!navigator.userActivation?.isActive &&
    !!frame.current &&
    document.activeElement === frame.current

  async function answerData(message: PageDataRequest) {
    const from = port.current
    if (message.type === 'data-change') {
      await appInputIsOver()
      // Another page was loaded meanwhile.
      if (port.current !== from) return
    }
    const allowed = message.type === 'data-load' || acted()
    const error = allowed ? await latest.current.onData(message) : 'needs_action'
    const done: AppMessage = { type: 'data-done', n: message.n, ...(error ? { error } : {}) }
    from?.postMessage(done)
  }

  function receive(data: unknown) {
    const now = performance.now()
    if (now - recent.current.since > FLOOD.ms) recent.current = { since: now, count: 0 }
    if (++recent.current.count > FLOOD.messages) return disconnect()
    const parsed = PageMessage.safeParse(data)
    if (!parsed.success) return disconnect()
    const message = parsed.data
    const { comments, marks, select, onSelect, onOpen } = latest.current
    if (message.type === 'data-load' || message.type === 'data-change') {
      void answerData(message)
      return
    }
    if (!comments) return
    if (message.type === 'found') {
      setFound((now) => (now?.join() === message.ids.join() ? now : message.ids))
    } else if (!acted()) {
      // Not something the person just did in the page.
    } else if (message.type === 'select') {
      if (select) onSelect(message.quote)
    } else if (marks.some((m) => m.id === message.id)) {
      onOpen(message.id)
    }
  }

  /** For the frame's `onLoad`. A frame that loads again has left our page: no link. */
  function connect(loaded: HTMLIFrameElement) {
    disconnect()
    if (frame.current === loaded) return
    frame.current = loaded
    const channel = new MessageChannel()
    port.current = channel.port1
    channel.port1.onmessage = (e) => receive(e.data)
    const hello: PageConnect = { type: 'ctxlayer:connect', version: PAGE_LINK_VERSION }
    // '*': the sandboxed page has no origin to name. Only this frame gets the port.
    loaded.contentWindow?.postMessage(hello, '*', [channel.port2])
    sendMarks()
  }

  const key = JSON.stringify([comments, marks, select])
  useEffect(sendMarks, [key])

  return {
    connect,
    found,
    focus: (id: string) => post({ type: 'focus', id }),
    sendData: (data: ArtifactData) => post({ type: 'data', ...data })
  }
}
