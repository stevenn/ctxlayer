import { useEffect, useState } from 'react'
import type { UserSearchResult } from '@ctxlayer/shared'
import { searchUsers } from './api'

export type FoundPerson = UserSearchResult[number]

/** Colleagues for what is being typed. Nobody until there are two characters. */
export function usePeopleSearch(query: string) {
  const [people, setPeople] = useState<UserSearchResult>([])

  // Debounced; the server wants at least two characters.
  useEffect(() => {
    const typed = query.trim()
    if (typed.length < 2) {
      setPeople([])
      return
    }
    const abort = new AbortController()
    const timer = setTimeout(() => {
      searchUsers(typed, abort.signal)
        .then((found) => {
          if (!abort.signal.aborted) setPeople(found)
        })
        .catch(() => {
          if (!abort.signal.aborted) setPeople([])
        })
    }, 180)
    return () => {
      clearTimeout(timer)
      abort.abort()
    }
  }, [query])

  /** The address only where the name does not tell people apart. */
  const labelOf = (u: FoundPerson) => {
    if (!u.name) return u.email
    const same = people.filter((r) => r.name === u.name).length > 1
    return same ? `${u.name} · ${u.email}` : u.name
  }
  return { people, labelOf }
}
