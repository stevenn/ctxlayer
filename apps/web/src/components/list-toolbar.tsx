import type { ReactNode } from 'react'
import { Button, CloseButton, TextInput } from '@mantine/core'
import { PageState } from './page-state'

/**
 * The row above a list's table: search first, then the screen's filters,
 * and how many rows are shown at the far end. Every list page lays its
 * controls out here (via `ListPageShell`'s `toolbar`), so search is always
 * in the same place and the title row holds only the title and the page's
 * primary action.
 */
export function ListToolbar({
  shown,
  total,
  noun,
  children
}: {
  /** Rows in the table now, and before search/filters. Omit to show no count. */
  shown?: number
  total?: number
  /** Singular: "user", "skill". */
  noun?: string
  children: ReactNode
}) {
  return (
    <div className="list-toolbar">
      {children}
      {shown != null && total != null && total > 0 && (
        <span className="list-toolbar-count" aria-live="polite">
          {shown === total ? total : `${shown} of ${total}`}
          {noun ? ` ${noun}${total === 1 ? '' : 's'}` : ''}
        </span>
      )}
    </div>
  )
}

/** The search field of a list. `label` names it for a screen reader. */
export function ListSearch({
  value,
  onChange,
  label,
  placeholder = 'Search…',
  disabled,
  width = 260
}: {
  value: string
  onChange: (value: string) => void
  label: string
  placeholder?: string
  disabled?: boolean
  width?: number
}) {
  return (
    <TextInput
      size="xs"
      type="search"
      aria-label={label}
      placeholder={placeholder}
      value={value}
      onChange={(e) => onChange(e.currentTarget.value)}
      disabled={disabled}
      leftSection={<SearchIcon />}
      rightSection={
        value ? (
          <CloseButton size="xs" aria-label="Clear search" onClick={() => onChange('')} />
        ) : null
      }
      className="list-toolbar-search"
      style={{ flexBasis: width }}
    />
  )
}

/** A list has rows, but the search and filters leave none. */
export function NoMatches({ onClear, children }: { onClear?: () => void; children?: ReactNode }) {
  return (
    <PageState mood="empty" compact>
      {children ?? 'Nothing matches the search and filters.'}
      {onClear && (
        <div>
          <Button variant="subtle" size="compact-xs" mt={4} onClick={onClear}>
            Clear search and filters
          </Button>
        </div>
      )}
    </PageState>
  )
}

function SearchIcon() {
  return (
    <svg
      viewBox="0 0 20 20"
      width={13}
      height={13}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.7}
      strokeLinecap="round"
      aria-hidden="true"
    >
      <circle cx={9} cy={9} r={5.5} />
      <path d="m13.5 13.5 3.5 3.5" />
    </svg>
  )
}
