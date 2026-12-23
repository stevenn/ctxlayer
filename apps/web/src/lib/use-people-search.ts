import { useEffect, useMemo, useState } from 'react'
import { searchPeople, type UserSearchResult } from '@ctxlayer/shared'
import { fetchPeople } from './api'

export type FoundPerson = UserSearchResult[number]

const SHOWN_MAX = 10
const KEEP_MS = 5 * 60_000

// One list for every box on the page. The last one stays in use while it is renewed.
let kept: { people: UserSearchResult; at: number } | null = null
let loading: Promise<UserSearchResult> | null = null

function loadPeople(): Promise<UserSearchResult> {
  if (kept && Date.now() - kept.at < KEEP_MS) return Promise.resolve(kept.people)
  loading ??= fetchPeople()
    .then((people) => {
      kept = { people, at: Date.now() }
      return people
    })
    .finally(() => {
      loading = null
    })
  return loading
}

/** For tests: forget who was loaded. */
export function resetPeople() {
  kept = null
  loading = null
}

/**
 * Colleagues for what is being typed. The list is loaded when the box appears, so
 * that names are there from the first letter. `state` says why there may be none.
 */
export function usePeopleSearch(query: string) {
  const [everyone, setEveryone] = useState(kept?.people ?? null)
  const [failed, setFailed] = useState(false)
  const typed = query.trim()
  const typing = typed !== ''

  // On mount, and again when someone starts to type: it may have failed, or be old.
  useEffect(() => {
    let gone = false
    loadPeople().then(
      (people) => {
        if (gone) return
        setEveryone(people)
        setFailed(false)
      },
      () => {
        if (!gone) setFailed(true)
      }
    )
    return () => {
      gone = true
    }
  }, [typing])

  const people = useMemo(
    () => (everyone && typed ? searchPeople(everyone, typed, SHOWN_MAX) : []),
    [everyone, typed]
  )
  const state = everyone ? 'ready' : failed ? 'failed' : 'loading'

  /** The address only where the name does not tell people apart. */
  const labelOf = (u: FoundPerson) => {
    if (!u.name) return u.email
    const same = people.filter((r) => r.name === u.name).length > 1
    return same ? `${u.name} · ${u.email}` : u.name
  }
  return { people, labelOf, state } as const
}

/** What to say below the box instead of names. Null when there is nothing to say. */
export const searchNote = (state: 'ready' | 'loading' | 'failed') =>
  state === 'loading'
    ? 'Loading names…'
    : state === 'failed'
      ? 'The list of colleagues could not be loaded. Try again.'
      : null
