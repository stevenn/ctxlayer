import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react'
import { mentionPieces } from './mention-text'

const SAME_AS_BOX = [
  'font',
  'letterSpacing',
  'padding',
  'borderWidth',
  'textIndent',
  'wordSpacing'
] as const

/**
 * Pills behind the names in a text box. A text box holds plain text only, so this
 * lies over it with the same text, invisible, laid out the same way.
 */
export function MentionPills({
  box,
  text,
  labels
}: {
  box: RefObject<HTMLTextAreaElement | null>
  text: string
  labels: string[]
}) {
  const layer = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    if (!box.current || !layer.current) return
    const style = getComputedStyle(box.current)
    for (const name of SAME_AS_BOX) layer.current.style[name] = style[name]
    // A scrollbar makes the lines of the box shorter.
    const borders = box.current.offsetWidth - box.current.clientWidth
    const bar = borders - 2 * Number.parseFloat(style.borderLeftWidth || '0')
    if (bar > 0) {
      layer.current.style.paddingRight = `${Number.parseFloat(style.paddingRight) + bar}px`
    }
    layer.current.scrollTop = box.current.scrollTop
  }, [text, labels])

  useEffect(() => {
    const el = box.current
    const follow = () => {
      if (el && layer.current) layer.current.scrollTop = el.scrollTop
    }
    el?.addEventListener('scroll', follow)
    return () => el?.removeEventListener('scroll', follow)
  }, [])

  return (
    <div ref={layer} className="mention-pills" aria-hidden>
      {mentionPieces(text, labels).map((piece, i) =>
        piece.mention ? <mark key={i}>{piece.text}</mark> : piece.text
      )}
      {/* An empty last line counts in a text box, but not here. */}
      {text.endsWith('\n') && ' '}
    </div>
  )
}
