import { useState } from 'react'
import { Button, Group, Stack, Text, TextInput } from '@mantine/core'
import { accountIdOf } from '../lib/api'
import { searchNote, usePeopleSearch, type FoundPerson } from '../lib/use-people-search'

export type Person = FoundPerson & { id: string }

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
  const { people: results, labelOf, state } = usePeopleSearch(query)
  const [failed, setFailed] = useState<string | null>(null)

  const pick = async (u: FoundPerson) => {
    setQuery('')
    setFailed(null)
    try {
      onPick({ ...u, id: await accountIdOf(u) })
    } catch {
      setFailed(`${u.name || u.email} could not be added. Try again.`)
    }
  }

  const shown = results.filter((u) => u.id === null || !exclude.includes(u.id))
  const note = query.trim() ? searchNote(state) : null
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
      {note && (
        <Text fz="xs" c="dimmed" role="status">
          {note}
        </Text>
      )}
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
