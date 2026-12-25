import { useEffect, useState } from 'react'
import { Select, Stack } from '@mantine/core'
import type { AdminGitSourceRow, GitCredStrategy, UpdateGitSourceRequest } from '@ctxlayer/shared'
import { SaveBar } from '../../../components/detail-page'
import { Section, STRATEGY_OPTIONS } from './helpers'

/** Whose credentials read the repository, and whose send changes back. */
export function CredentialsForm({
  row,
  busy,
  onSave
}: {
  row: AdminGitSourceRow
  busy: boolean
  onSave: (patch: UpdateGitSourceRequest) => void
}) {
  const [read, setRead] = useState<GitCredStrategy>(row.readStrategy)
  const [write, setWrite] = useState<GitCredStrategy>(row.writeStrategy)
  useEffect(() => {
    setRead(row.readStrategy)
    setWrite(row.writeStrategy)
  }, [row.readStrategy, row.writeStrategy])
  const dirty = read !== row.readStrategy || write !== row.writeStrategy

  return (
    <Section title="Whose credentials are used">
      <Stack gap="sm">
        <Select
          label="Reading the repository"
          data={STRATEGY_OPTIONS}
          value={read}
          onChange={(v) => v && setRead(v as GitCredStrategy)}
          allowDeselect={false}
          description="A shared token keeps the scheduled check running by itself. With personal credentials, one person's connection has to be chosen for it (below)."
        />
        <Select
          label="Sending changes back"
          data={STRATEGY_OPTIONS}
          value={write}
          onChange={(v) => v && setWrite(v as GitCredStrategy)}
          allowDeselect={false}
          description="Edits made in ctxlayer go back as a pull request. Personal credentials make the editor its author; otherwise the shared token is."
        />
        <SaveBar
          dirty={dirty}
          busy={busy}
          onSave={() => onSave({ readStrategy: read, writeStrategy: write })}
          onReset={() => {
            setRead(row.readStrategy)
            setWrite(row.writeStrategy)
          }}
        />
      </Stack>
    </Section>
  )
}
