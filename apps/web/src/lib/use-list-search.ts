import { useMemo, useRef, useState } from 'react'

/**
 * Client-side text search for the list screens: the one way a list is
 * searched, so every list matches the same way. Each whitespace-separated
 * term must appear somewhere in the row's text (case-insensitive), so
 * "anna admin" finds the admin called Anna whichever column each is in.
 *
 * Pass the rows AFTER the screen's own filters and BEFORE `useTableSort`:
 *   filters → useListSearch → useTableSort → table
 */
export function useListSearch<T>(
  rows: readonly T[] | null | undefined,
  /** The text a row is found by. Nullish entries are skipped. */
  text: (row: T) => ReadonlyArray<string | null | undefined>
): { query: string; setQuery: (q: string) => void; filtered: T[] | null } {
  const [query, setQuery] = useState('')
  // Latest getter without forcing callers to memoise the inline literal.
  const textRef = useRef(text)
  textRef.current = text

  const filtered = useMemo(() => {
    if (!rows) return null
    const terms = query.toLowerCase().split(/\s+/).filter(Boolean)
    if (terms.length === 0) return [...rows]
    return rows.filter((row) => {
      const hay = textRef.current(row).filter(Boolean).join('\n').toLowerCase()
      return terms.every((t) => hay.includes(t))
    })
  }, [rows, query])

  return { query, setQuery, filtered }
}
