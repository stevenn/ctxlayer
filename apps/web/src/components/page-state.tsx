import type { ReactNode } from 'react'
import { Mascot, type MascotMood } from './mascot'

/**
 * What a page shows in place of its content: loading, nothing yet, nothing
 * matches, failed, or waiting for a choice (`mood="waiting"`). One look for all of them, with the mascot saying which.
 * `compact` is for a state inside a section or a table area rather than a
 * whole page.
 */
export function PageState({
  mood,
  title,
  compact = false,
  children
}: {
  mood: MascotMood
  title?: ReactNode
  compact?: boolean
  children?: ReactNode
}) {
  return (
    <div
      className={`page-state page-state--${mood}${compact ? ' page-state--compact' : ''}`}
      role={mood === 'loading' ? 'status' : undefined}
    >
      <Mascot size={compact ? 48 : 64} mood={mood} />
      {title && <div className="page-state-title">{title}</div>}
      {children && <div className="page-state-body">{children}</div>}
    </div>
  )
}

/** The loading state every page shares. */
export function Loading({ compact }: { compact?: boolean }) {
  return (
    <PageState mood="loading" compact={compact}>
      Loading…
    </PageState>
  )
}
