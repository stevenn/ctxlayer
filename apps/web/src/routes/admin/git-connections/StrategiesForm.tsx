import { useEffect, useState } from 'react'
import { Select, Stack } from '@mantine/core'
import type {
  AdminGitConnectionRow,
  GitCredStrategy,
  UpdateGitConnectionRequest
} from '@ctxlayer/shared'
import { SaveBar } from '../../../components/detail-page'
import { Section, STRATEGY_OPTIONS } from '../git-sources/helpers'

/** Whose credentials read this connection's repositories, and whose send changes back. */
export function StrategiesForm({
  row,
  busy,
  onSave
}: {
  row: AdminGitConnectionRow
  busy: boolean
  onSave: (patch: UpdateGitConnectionRequest) => void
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
          label="Reading the repositories"
          data={STRATEGY_OPTIONS}
          value={read}
          onChange={(v) => v && setRead(v as GitCredStrategy)}
          allowDeselect={false}
          description="A shared token keeps the scheduled check running by itself. With personal credentials, each repository needs one person's connection chosen for it (on the repository's page)."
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
