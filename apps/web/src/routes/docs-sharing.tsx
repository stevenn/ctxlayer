import { useState } from 'react'
import { ActionIcon, Alert, Checkbox, Group, Modal, Stack, Text } from '@mantine/core'
import { PersonSearch } from '../components/person-search'
import { addDocEditor, fetchDocEditors, removeDocEditor } from '../lib/api'
import { useBusyAction } from '../lib/use-busy'
import { useLoad } from '../lib/use-load'

interface Props {
  docId: string
  onClose: () => void
}

// This dialog predates lib/explain — it surfaces the raw error message.
function rawMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

export function SharingDialog({ docId, onClose }: Props) {
  // One error channel shared by the editors load and the grant/revoke actions.
  const [error, setError] = useState<string | null>(null)
  const { data: editors, reload } = useLoad((signal) => fetchDocEditors(docId, signal), [docId], {
    explain: (err) => `Could not load sharing: ${rawMessage(err)}`,
    onError: setError
  })

  // Surface failures so the user sees why the checkbox or list didn't
  // move. Without this the UI silently reverts and looks broken.
  const { busy, run: withBusy } = useBusyAction({ explain: rawMessage, setError })

  async function grantUser(userId: string) {
    await withBusy(async () => {
      await addDocEditor(docId, { kind: 'user', userId })
      await reload()
    }, 'Grant')
  }

  async function revokeUser(userId: string) {
    await withBusy(async () => {
      await removeDocEditor(docId, 'user', userId)
      await reload()
    }, 'Revoke')
  }

  async function toggleEveryone(next: boolean) {
    await withBusy(
      async () => {
        if (next) await addDocEditor(docId, { kind: 'everyone' })
        else await removeDocEditor(docId, 'everyone', '')
        await reload()
      },
      next ? 'Grant everyone' : 'Revoke everyone'
    )
  }

  return (
    <Modal opened onClose={onClose} title="Sharing" centered size="md">
      <Stack gap="md">
        {error && (
          <Alert color="red" variant="light" radius="sm">
            {error}
          </Alert>
        )}

        <Checkbox
          label="Anyone in the org can edit"
          checked={editors?.everyone ?? false}
          disabled={!editors || busy}
          onChange={(e) => toggleEveryone(e.currentTarget.checked)}
        />

        <PersonSearch
          label="Add by email"
          actionLabel="Add"
          disabled={busy}
          onPick={(u) => void grantUser(u.id)}
        />

        <Stack gap={6}>
          <Text fz="sm" c="dimmed">
            Editors
          </Text>
          {!editors && <Text c="dimmed">Loading…</Text>}
          {editors && editors.users.length === 0 && (
            <Text c="dimmed" fz="sm">
              {editors.everyone
                ? 'Anyone in the org can edit this doc.'
                : 'No editors granted yet.'}
            </Text>
          )}
          {editors && editors.users.length > 0 && (
            <Stack gap={0} style={{ borderTop: '1px solid var(--border)' }}>
              {editors.users.map((u) => (
                <Group
                  key={u.userId}
                  justify="space-between"
                  px="sm"
                  py={8}
                  style={{ borderBottom: '1px solid var(--border)' }}
                >
                  <Text fz="sm">
                    {u.email}
                    {u.name ? ` · ${u.name}` : ''}
                  </Text>
                  <ActionIcon
                    variant="subtle"
                    color="red"
                    disabled={busy}
                    onClick={() => revokeUser(u.userId)}
                    aria-label={`Remove ${u.email}`}
                  >
                    ×
                  </ActionIcon>
                </Group>
              ))}
            </Stack>
          )}
        </Stack>
      </Stack>
    </Modal>
  )
}
