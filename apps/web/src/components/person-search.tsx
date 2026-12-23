import { useEffect, useState } from 'react'
import { Button, Group, Stack, Text, TextInput } from '@mantine/core'
import type { UserSearchResult } from '@ctxlayer/shared'
import { searchUsers } from '../lib/api'

type Person = UserSearchResult[number]

/** Find a member by the start of their email address, and pick them. */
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

  // Debounced; the server wants at least two characters.
  useEffect(() => {
    const prefix = query.trim()
    if (prefix.length < 2) {
      setResults([])
      return
    }
    const abort = new AbortController()
    const timer = setTimeout(() => {
      searchUsers(prefix, abort.signal)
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

  const shown = results.filter((u) => !exclude.includes(u.id))
  return (
    <Stack gap={6}>
      <TextInput
        type="email"
        size="sm"
        label={label}
        value={query}
        onChange={(e) => setQuery(e.currentTarget.value)}
        placeholder="Start of their email address"
        autoComplete="off"
      />
      {shown.map((u) => (
        <Group
          key={u.id}
          justify="space-between"
          wrap="nowrap"
          px="sm"
          py={6}
          style={{ border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)' }}
        >
          <Text fz="sm" truncate>
            {u.email}
            {u.name ? ` · ${u.name}` : ''}
          </Text>
          <Button
            size="xs"
            variant="default"
            style={{ flexShrink: 0 }}
            disabled={disabled}
            aria-label={`${actionLabel} ${u.email}`}
            onClick={() => {
              setQuery('')
              onPick(u)
            }}
          >
            {actionLabel}
          </Button>
        </Group>
      ))}
    </Stack>
  )
}
