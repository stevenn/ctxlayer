import { useState } from 'react'
import { Alert, Button, Group, Stack, Text, Textarea } from '@mantine/core'
import type { Invite } from '@ctxlayer/shared'
import { SortTh } from '../../components/admin-bits'
import { ListPageShell } from '../../components/list-page-shell'
import { ListSearch, ListToolbar, NoMatches } from '../../components/list-toolbar'
import { adminCreateInvites, adminDeleteInvite, fetchInvites } from '../../lib/api'
import { bodyMessage, explain as explainBase } from '../../lib/explain'
import { absDate } from '../../lib/time'
import { useBusyAction } from '../../lib/use-busy'
import { useListSearch } from '../../lib/use-list-search'
import { useLoad } from '../../lib/use-load'
import { useTableSort } from '../../lib/use-table-sort'
import { useDialogs } from '../../lib/dialogs'

/**
 * Admin · Invites. Pre-authorise emails — a matching sign-in is admitted
 * automatically (as `active`). Useful under any policy; required under the
 * `invite` ACCESS_POLICY. See docs/plan/L-entitlement.md.
 */
export function AdminInvites() {
  const { confirm } = useDialogs()
  const [error, setError] = useState<string | null>(null)
  const [info, setInfo] = useState<string | null>(null)
  const [emails, setEmails] = useState('')

  const { data: items, reload } = useLoad(fetchInvites, [], { explain, onError: setError })
  const { busy, run: withBusy } = useBusyAction({
    explain,
    // one error state shared with the load above
    setError,
    onStart: () => setInfo(null)
  })

  const search = useListSearch(items, (i) => [
    i.email,
    i.invitedByEmail,
    i.redeemedAt ? 'redeemed' : 'pending'
  ])
  const sort = useTableSort(
    search.filtered,
    {
      email: (i) => i.email.toLowerCase(),
      // Pending first when ascending: an open invite is the one to act on.
      status: (i) => i.redeemedAt ?? 0,
      invitedBy: (i) => i.invitedByEmail?.toLowerCase(),
      createdAt: (i) => i.createdAt
    },
    { key: 'createdAt', descFirst: ['createdAt'] }
  )
  const rows = sort.sorted

  const submit = () =>
    withBusy(async () => {
      const r = await adminCreateInvites(emails)
      const parts = [`${r.added} added`, `${r.skipped} skipped`]
      if (r.invalid.length) parts.push(`${r.invalid.length} invalid: ${r.invalid.join(', ')}`)
      setInfo(parts.join(' · '))
      setEmails('')
      await reload()
    }, 'Invite')

  // The confirm dialog stays outside `withBusy` so the buttons don't show
  // busy while the dialog is open.
  async function remove(inv: Invite) {
    const ok = await confirm({
      title: 'Delete invite?',
      message: `Remove the invite for ${inv.email}? They'll no longer be pre-authorised.`,
      confirmLabel: 'Delete',
      danger: true
    })
    if (!ok) return
    await withBusy(async () => {
      await adminDeleteInvite(inv.id)
      await reload()
    }, 'Delete')
  }

  return (
    <ListPageShell
      title="Admin · Invites"
      description={
        <>
          <Text c="dimmed" fz="sm" mb="md">
            Pre-authorise people by email. A matching sign-in is admitted automatically. Paste one
            or many addresses (comma, space, or newline separated).
          </Text>
          <Stack gap="xs" mb="lg">
            <Textarea
              aria-label="Email addresses to invite"
              placeholder={'alice@example.com\nbob@example.com'}
              value={emails}
              onChange={(e) => setEmails(e.currentTarget.value)}
              autosize
              minRows={2}
              maxRows={8}
              disabled={busy}
            />
            <Group justify="flex-end">
              <Button size="xs" onClick={submit} disabled={busy || !emails.trim()}>
                Invite
              </Button>
            </Group>
          </Stack>
          {info && (
            <Alert
              color="green"
              variant="light"
              radius="sm"
              mb="md"
              withCloseButton
              onClose={() => setInfo(null)}
            >
              {info}
            </Alert>
          )}
        </>
      }
      toolbar={
        items && items.length > 0 ? (
          <ListToolbar shown={rows?.length} total={items.length} noun="invite">
            <ListSearch
              label="Search invites"
              placeholder="Search by email or status…"
              value={search.query}
              onChange={search.setQuery}
            />
          </ListToolbar>
        ) : null
      }
      error={error}
      loading={!items && !error}
      empty={items && items.length === 0 ? 'No invites yet.' : null}
    >
      {rows && rows.length === 0 && <NoMatches onClear={() => search.setQuery('')} />}
      {rows && rows.length > 0 && (
        <table className="data-table">
          <thead>
            <tr>
              <SortTh sort={sort} column="email" label="Email" />
              <SortTh sort={sort} column="status" label="Status" />
              <SortTh sort={sort} column="invitedBy" label="Invited by" />
              <SortTh sort={sort} column="createdAt" label="Created" />
              <th aria-label="Actions" />
            </tr>
          </thead>
          <tbody>
            {rows.map((inv) => (
              <tr key={inv.id}>
                <td style={{ fontWeight: 500 }}>{inv.email}</td>
                <td className="text-muted">
                  {inv.redeemedAt ? `redeemed ${absDate(inv.redeemedAt)}` : 'pending'}
                </td>
                <td className="text-muted">{inv.invitedByEmail ?? '—'}</td>
                <td className="text-muted">{absDate(inv.createdAt)}</td>
                <td style={{ textAlign: 'right' }}>
                  <Button
                    size="compact-xs"
                    variant="subtle"
                    color="red"
                    onClick={() => remove(inv)}
                    disabled={busy}
                  >
                    Delete
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </ListPageShell>
  )
}

function explain(err: unknown): string {
  return explainBase(err, {
    403: 'Admin permission required.',
    400: (e) => bodyMessage(e) ?? 'Server rejected the request.'
  })
}
