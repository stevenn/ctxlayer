import { useCallback, useState, type ReactNode } from 'react'
import { clickableRow } from '../lib/a11y'

/**
 * Small inline-SVG chevron. Points right when collapsed, rotates 90°
 * to point down when expanded. SVG keeps the icon crisp at any zoom
 * level and avoids the font-rendering oddities you get with `▸` /
 * `>`-style character chevrons.
 */
export function ExpandChevron({ open }: { open: boolean }) {
  return (
    <svg
      viewBox="0 0 16 16"
      width={14}
      height={14}
      style={{
        display: 'inline-block',
        verticalAlign: 'middle',
        transform: open ? 'rotate(90deg)' : 'rotate(0deg)',
        transition: 'transform 120ms ease',
        color: 'var(--text-muted)'
      }}
      aria-hidden="true"
    >
      <path
        d="M6 3.5 L10.5 8 L6 12.5"
        fill="none"
        stroke="currentColor"
        strokeWidth={1.75}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

/**
 * A table row that opens in place, for records that are read and not
 * edited (an audit entry, a job run, a client registration): the detail
 * shows under the row, in the list's own context, and several can be open
 * to compare. Things that are EDITED get a page of their own instead
 * (`DetailPage`).
 *
 *   const rows = useExpandedRows()
 *   <tr {...expandableRow(rows.isOpen(id), () => rows.toggle(id))}>
 *     <ExpandCell open={rows.isOpen(id)} /> …
 *   </tr>
 *   {rows.isOpen(id) && <DetailRow colSpan={6}>…</DetailRow>}
 */
export function useExpandedRows() {
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set())
  const toggle = useCallback((id: string) => {
    setOpen((prev) => {
      const next = new Set(prev)
      if (!next.delete(id)) next.add(id)
      return next
    })
  }, [])
  const show = useCallback((id: string) => {
    setOpen((prev) => (prev.has(id) ? prev : new Set(prev).add(id)))
  }, [])
  return { isOpen: (id: string) => open.has(id), toggle, show }
}

/** Props for the `<tr>` that opens: keyboard-operable, says its state. */
export function expandableRow(open: boolean, onToggle: () => void) {
  return { ...clickableRow(onToggle), 'aria-expanded': open }
}

/** First cell of an expandable row. Its header is `<th className="cell-expand" />`. */
export function ExpandCell({ open }: { open: boolean }) {
  return (
    <td className="cell-expand">
      <ExpandChevron open={open} />
    </td>
  )
}

/** The opened detail, spanning the table under its row. */
export function DetailRow({ colSpan, children }: { colSpan: number; children: ReactNode }) {
  return (
    <tr className="row-detail">
      <td colSpan={colSpan}>{children}</td>
    </tr>
  )
}
