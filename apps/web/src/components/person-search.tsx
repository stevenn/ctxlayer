import { useEffect, useState } from 'react'
import { Button, Group, Stack, Text, TextInput } from '@mantine/core'
import type { UserSearchResult } from '@ctxlayer/shared'
import { accountIdOf, searchUsers } from '../lib/api'

type Found = UserSearchResult[number]
export type Person = Found & { id: string }

/** Find a colleague by name or email address, and pick them. */
export function PersonSearch({
  label,
  actionLabel,
  disabled,
  exclude = [],
  onPick
}: {
  label: string
  actionLabel: string
  disabled?: boolean
  /** User ids to leave out of the results. */
  exclude?: string[]
  onPick: (person: Person) => void
}) {
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<UserSearchResult>([])
  const [failed, setFailed] = useState<string | null>(null)

  // Debounced; the server wants at least two characters.
  useEffect(() => {
    const typed = query.trim()
    if (typed.length < 2) {
      setResults([])
      return
    }
    const abort = new AbortController()
    const timer = setTimeout(() => {
      searchUsers(typed, abort.signal)
        .then(setResults)
        .catch(() => {
          if (!abort.signal.aborted) setResults([])
        })
    }, 180)
    return () => {
      clearTimeout(timer)
      abort.abort()
    }
  }, [query])

  const pick = async (u: Found) => {
    setQuery('')
    setFailed(null)
    try {
      onPick({ ...u, id: await accountIdOf(u) })
    } catch {
      setFailed(`${u.name || u.email} could not be added. Try again.`)
    }
  }

  const shown = results.filter((u) => u.id === null || !exclude.includes(u.id))
  // The address only where the name does not tell people apart.
  const labelOf = (u: Found) => {
    if (!u.name) return u.email
    const same = results.filter((r) => r.name === u.name).length > 1
    return same ? `${u.name} · ${u.email}` : u.name
  }
  return (
    <Stack gap={6}>
      <TextInput
        size="sm"
        label={label}
        value={query}
        onChange={(e) => setQuery(e.currentTarget.value)}
        placeholder="Name or email address"
        error={failed}
        autoComplete="off"
      />
      {shown.map((u) => (
        <Group
          key={u.email}
          justify="space-between"
          wrap="nowrap"
          px="sm"
          py={6}
          style={{ border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)' }}
        >
          <Text fz="sm" truncate>
            {labelOf(u)}
          </Text>
          <Button
            size="xs"
            variant="default"
            style={{ flexShrink: 0 }}
            disabled={disabled}
            aria-label={`${actionLabel} ${labelOf(u)}`}
            title={u.email}
            onClick={() => void pick(u)}
          >
            {actionLabel}
          </Button>
        </Group>
      ))}
    </Stack>
  )
}
