import { useCallback, useEffect, useRef, useState } from 'react'
import {
  PAGE_LINK_VERSION,
  PageMessage,
  type AppMessage,
  type ArtifactQuote,
  type PageConnect
} from '@ctxlayer/shared'

// Our script answers each `marks`, and reports at most twice a second.
const FLOOD = { messages: 100, ms: 10_000 }

export type PageMark = { id: string } & ArtifactQuote

/**
 * The viewer's end of the link with a hosted page (artifact-page-link.ts in shared).
 *
 * The page is untrusted, so: it hears only which texts to mark; what it sends is
 * parsed, and the first message that breaks the contract ends the link, as does a
 * flood; and it can open something here only right after the person did something,
 * while the page has the focus. Typing in the app itself therefore does not count.
 */
export function usePageLink({
  enabled,
  marks,
  select,
  onSelect,
  onOpen
}: {
  /** The person may comment. */
  enabled: boolean
  marks: PageMark[]
  /** Offer to comment on selected text. */
  select: boolean
  onSelect: (quote: ArtifactQuote) => void
  onOpen: (id: string) => void
}) {
  const port = useRef<MessagePort | null>(null)
  const frame = useRef<HTMLIFrameElement | null>(null)
  // The marks that are on the page. Null while there is no page to ask.
  const [found, setFound] = useState<string[] | null>(null)
  const recent = useRef({ since: 0, count: 0 })
  const latest = useRef({ marks, select, onSelect, onOpen })
  latest.current = { marks, select, onSelect, onOpen }

  const post = (message: AppMessage) => port.current?.postMessage(message)
  const sendMarks = () =>
    post({ type: 'marks', marks: latest.current.marks, select: latest.current.select })

  const disconnect = useCallback(() => {
    port.current?.close()
    port.current = null
    setFound(null)
  }, [])
  useEffect(() => disconnect, [disconnect])
  useEffect(() => {
    if (!enabled) disconnect()
  }, [enabled, disconnect])

  function receive(data: unknown) {
    const now = performance.now()
    if (now - recent.current.since > FLOOD.ms) recent.current = { since: now, count: 0 }
    if (++recent.current.count > FLOOD.messages) return disconnect()
    const parsed = PageMessage.safeParse(data)
    if (!parsed.success) return disconnect()
    const message = parsed.data
    const { marks, select, onSelect, onOpen } = latest.current
    if (message.type === 'found') {
      setFound((now) => (now?.join() === message.ids.join() ? now : message.ids))
    } else if (
      !navigator.userActivation?.isActive ||
      !frame.current ||
      document.activeElement !== frame.current
    ) {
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

  const key = JSON.stringify([marks, select])
  useEffect(sendMarks, [key])

  return { connect, found, focus: (id: string) => post({ type: 'focus', id }) }
}
