import { useState } from 'react'
import { Alert, Anchor, Button, Group, Modal, Stack, Text } from '@mantine/core'
import type { AdminArtifact } from '@ctxlayer/shared'
import { SortTh } from '../../components/admin-bits'
import { ListPageShell } from '../../components/list-page-shell'
import { ListSearch, ListToolbar, NoMatches } from '../../components/list-toolbar'
import { PersonSearch, type Person } from '../../components/person-search'
import {
  adminDeleteArtifact,
  adminFetchArtifacts,
  adminRemovePublicLink,
  adminTransferArtifact
} from '../../lib/api'
import { useDialogs } from '../../lib/dialogs'
import { personLabel } from '../../lib/person'
import { relativeTime } from '../../lib/time'
import { useBusyAction } from '../../lib/use-busy'
import { useListSearch } from '../../lib/use-list-search'
import { useLoad } from '../../lib/use-load'
import { useTableSort } from '../../lib/use-table-sort'
import { explain } from '../artifacts/helpers'

const ownerOf = (a: AdminArtifact) => (a.owner ? personLabel(a.owner) : 'No owner')

/**
 * Admin · Artifacts: every page by title and owner, to hand one over or delete it.
 * Public links are shown, and can be removed. It opens no page itself: a page that is not shared with an admin is private to them too.
 */
export function AdminArtifacts() {
  const dialogs = useDialogs()
  const [moving, setMoving] = useState<AdminArtifact | null>(null)
  const { data: items, error, reload } = useLoad(adminFetchArtifacts, [], { explain })
  const { busy, error: failed, run } = useBusyAction({ explain })

  const search = useListSearch(items, (a) => [
    a.title,
    ownerOf(a),
    a.owner?.email,
    a.publicLink && 'public'
  ])
  const sort = useTableSort(
    search.filtered,
    {
      title: (a) => a.title.toLowerCase(),
      owner: (a) => ownerOf(a).toLowerCase(),
      updatedAt: (a) => a.updatedAt
    },
    { key: 'updatedAt', descFirst: ['updatedAt'] }
  )
  const shown = sort.sorted ?? []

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

  async function unpublish(a: AdminArtifact) {
    const ok = await dialogs.confirm({
      title: `Remove the public link of "${a.title}"?`,
      message: 'The public address stops working for good. Access inside the organization stays.',
      confirmLabel: 'Remove link',
      danger: true
    })
    if (!ok) return
    await run(async () => {
      await adminRemovePublicLink(a.id)
      await reload()
    }, 'Remove')
  }

  return (
    <>
      <ListPageShell
        title="Admin · Artifacts"
        toolbar={
          items && items.length > 0 ? (
            <ListToolbar shown={shown.length} total={items.length} noun="artifact">
              <ListSearch
                label="Search artifacts"
                placeholder="Search by title or owner…"
                value={search.query}
                onChange={search.setQuery}
              />
            </ListToolbar>
          ) : null
        }
        description={
          <Text fz="sm" c="dimmed" mb="md">
            Hand a page over or delete it, for example when its owner has left. You can open only
            the pages that are yours or shared with you.
          </Text>
        }
        error={error ?? failed}
        loading={!items && !error}
        empty={items?.length === 0 ? 'No artifacts yet.' : null}
      >
        {items && items.length > 0 && shown.length === 0 && (
          <NoMatches onClear={() => search.setQuery('')} />
        )}
        {shown.length > 0 && (
          <table className="data-table">
            <thead>
              <tr>
                <SortTh sort={sort} column="title" label="Title" />
                <SortTh sort={sort} column="owner" label="Owner" />
                <SortTh sort={sort} column="updatedAt" label="Updated" />
                <th aria-label="Actions" />
              </tr>
            </thead>
            <tbody>
              {shown.map((a) => (
                <tr key={a.id}>
                  <td style={{ fontWeight: 500 }}>
                    {a.title}
                    {a.publicLink && (
                      <Anchor
                        href={a.publicLink.url}
                        target="_blank"
                        rel="noreferrer"
                        fz="xs"
                        ml="xs"
                        aria-label={`Public page of ${a.title}`}
                      >
                        Public
                      </Anchor>
                    )}
                  </td>
                  <td className="text-muted" title={a.owner?.email || undefined}>
                    {ownerOf(a)}
                  </td>
                  <td className="text-muted">{relativeTime(a.updatedAt)}</td>
                  <td>
                    <Group gap="xs" justify="flex-end" wrap="nowrap">
                      {a.publicLink && (
                        <Button
                          size="compact-xs"
                          variant="default"
                          disabled={busy}
                          aria-label={`Remove public link of ${a.title}`}
                          onClick={() => void unpublish(a)}
                        >
                          Remove public link…
                        </Button>
                      )}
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
              {artifact.publicLink ? ' The public link stops working.' : ''}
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
