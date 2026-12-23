import { useState } from 'react'
import { Alert, Button, Group, Modal, Stack, Text, TextInput } from '@mantine/core'
import type { AdminArtifact } from '@ctxlayer/shared'
import { ListPageShell } from '../../components/list-page-shell'
import { PersonSearch, type Person } from '../../components/person-search'
import { adminDeleteArtifact, adminFetchArtifacts, adminTransferArtifact } from '../../lib/api'
import { useDialogs } from '../../lib/dialogs'
import { personLabel } from '../../lib/person'
import { relativeTime } from '../../lib/time'
import { useBusyAction } from '../../lib/use-busy'
import { useLoad } from '../../lib/use-load'
import { explain } from '../artifacts/helpers'

const ownerOf = (a: AdminArtifact) => (a.owner ? personLabel(a.owner) : 'No owner')

/**
 * Admin · Artifacts: every page by title and owner, to hand one over or delete it.
 * It opens none: a page that is not shared with an admin is private to them too.
 */
export function AdminArtifacts() {
  const dialogs = useDialogs()
  const [query, setQuery] = useState('')
  const [moving, setMoving] = useState<AdminArtifact | null>(null)
  const { data: items, error, reload } = useLoad(adminFetchArtifacts, [], { explain })
  const { busy, error: failed, run } = useBusyAction({ explain })

  const q = query.trim().toLowerCase()
  const shown = (items ?? []).filter((a) =>
    [a.title, ownerOf(a), a.owner?.email ?? ''].some((text) => text.toLowerCase().includes(q))
  )

  async function remove(a: AdminArtifact) {
    const ok = await dialogs.confirm({
      title: `Delete "${a.title}"?`,
      message: 'The link stops working for its owner and everyone it is shared with.',
      confirmLabel: 'Delete',
      danger: true
    })
    if (!ok) return
    await run(async () => {
      await adminDeleteArtifact(a.id)
      await reload()
    }, 'Delete')
  }

  return (
    <>
      <ListPageShell
        title="Admin · Artifacts"
        action={
          <TextInput
            size="xs"
            aria-label="Filter artifacts"
            placeholder="Filter by title or owner…"
            value={query}
            onChange={(e) => setQuery(e.currentTarget.value)}
            w={240}
          />
        }
        description={
          <Text fz="sm" c="dimmed" mb="md">
            Hand a page over or delete it, for example when its owner has left. You can open only the
            pages that are yours or shared with you.
          </Text>
        }
        error={error ?? failed}
        loading={!items && !error}
        empty={items?.length === 0 ? <Text c="dimmed">No artifacts yet.</Text> : null}
      >
        {items && items.length > 0 && shown.length === 0 && (
          <Text c="dimmed">No artifacts match this filter.</Text>
        )}
        {shown.length > 0 && (
          <table className="data-table">
            <thead>
              <tr>
                <th>Title</th>
                <th>Owner</th>
                <th>Updated</th>
                <th aria-label="Actions" />
              </tr>
            </thead>
            <tbody>
              {shown.map((a) => (
                <tr key={a.id}>
                  <td style={{ fontWeight: 500 }}>{a.title}</td>
                  <td className="text-muted" title={a.owner?.email || undefined}>
                    {ownerOf(a)}
                  </td>
                  <td className="text-muted">{relativeTime(a.updatedAt)}</td>
                  <td>
                    <Group gap="xs" justify="flex-end" wrap="nowrap">
                      <Button
                        size="compact-xs"
                        variant="default"
                        disabled={busy}
                        aria-label={`Transfer ${a.title}`}
                        onClick={() => setMoving(a)}
                      >
                        Transfer…
                      </Button>
                      <Button
                        size="compact-xs"
                        variant="light"
                        color="red"
                        disabled={busy}
                        aria-label={`Delete ${a.title}`}
                        onClick={() => void remove(a)}
                      >
                        Delete…
                      </Button>
                    </Group>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </ListPageShell>
      {moving && (
        <TransferModal
          artifact={moving}
          onClose={() => setMoving(null)}
          onDone={async () => {
            setMoving(null)
            await reload()
          }}
        />
      )}
    </>
  )
}

function TransferModal({
  artifact,
  onClose,
  onDone
}: {
  artifact: AdminArtifact
  onClose: () => void
  onDone: () => Promise<void>
}) {
  const [to, setTo] = useState<Person | null>(null)
  const { busy, error, run } = useBusyAction({ explain })
  return (
    <Modal opened onClose={onClose} title={`Transfer "${artifact.title}"`} centered radius="lg">
      <Stack gap="md">
        {error && (
          <Alert color="red" variant="light">
            {error}
          </Alert>
        )}
        {to ? (
          <>
            <Text fz="sm">
              Make {to.name || to.email} the owner? They can then open, share and delete it.
              {artifact.owner ? ` ${ownerOf(artifact)} keeps edit access.` : ''}
            </Text>
            <Group justify="flex-end" gap="xs">
              <Button size="xs" variant="default" onClick={() => setTo(null)}>
                Back
              </Button>
              <Button
                size="xs"
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    await adminTransferArtifact(artifact.id, to.id)
                    await onDone()
                  }, 'Transfer')
                }
              >
                Transfer
              </Button>
            </Group>
          </>
        ) : (
          <PersonSearch
            label="New owner"
            actionLabel="Choose"
            exclude={artifact.owner ? [artifact.owner.id] : []}
            onPick={setTo}
          />
        )}
      </Stack>
    </Modal>
  )
}
