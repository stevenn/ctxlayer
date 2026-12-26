import { useMemo, useState } from 'react'
import { Badge, SegmentedControl } from '@mantine/core'
import { useNavigate } from 'react-router-dom'
import type { AdminUserRow, UserStatus } from '@ctxlayer/shared'
import { fetchAdminUsers } from '../../lib/api'
import { SortTh } from '../../components/admin-bits'
import { ListPageShell } from '../../components/list-page-shell'
import { ListSearch, ListToolbar, NoMatches } from '../../components/list-toolbar'
import { clickableRow } from '../../lib/a11y'
import { bodyMessage, explain as explainBase } from '../../lib/explain'
import { relativeTime } from '../../lib/time'
import { useListSearch } from '../../lib/use-list-search'
import { useLoad } from '../../lib/use-load'
import { useTableSort } from '../../lib/use-table-sort'

type StatusFilter = 'all' | UserStatus

/** Admin · Users. A user opens on their own page (user-page.tsx). */
export function AdminUsers() {
  const { data: items, error } = useLoad(fetchAdminUsers, [], { explain })
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all')
  const nav = useNavigate()
  const open = (id: string) => nav(`/app/admin/users/${encodeURIComponent(id)}`)

  const counts = useMemo(() => {
    const c = { all: items?.length ?? 0, active: 0, pending: 0, suspended: 0 }
    for (const u of items ?? []) c[u.status]++
    return c
  }, [items])

  const inStatus = useMemo(
    () => items?.filter((u) => statusFilter === 'all' || u.status === statusFilter) ?? null,
    [items, statusFilter]
  )
  const search = useListSearch(inStatus, (u) => [u.email, u.name, u.idp, u.role, teamLabel(u)])

  // Sorted view of the filtered rows. Defaults to email ascending, which
  // is the order the API already returns — so the first paint is unchanged.
  const sort = useTableSort(
    search.filtered,
    {
      email: (u) => u.email.toLowerCase(),
      name: (u) => u.name?.toLowerCase(),
      idp: (u) => u.idp,
      role: (u) => u.role,
      status: (u) => u.status,
      // Teamless users sink to the bottom rather than sorting as "".
      teams: (u) => teamLabel(u) || null,
      credentialCount: (u) => u.credentialCount,
      lastSeenAt: (u) => u.lastSeenAt
    },
    { key: 'email', descFirst: ['credentialCount', 'lastSeenAt'] }
  )
  const rows = sort.sorted

  return (
    <ListPageShell
      title="Admin · Users"
      titleExtra={
        counts.pending > 0 && (
          <Badge color="yellow" variant="filled" radius="sm">
            {counts.pending} pending
          </Badge>
        )
      }
      toolbar={
        items && items.length > 0 ? (
          <ListToolbar shown={rows?.length} total={items.length} noun="user">
            <ListSearch
              label="Search users"
              placeholder="Search by email, name or team…"
              value={search.query}
              onChange={search.setQuery}
            />
            <SegmentedControl
              size="xs"
              aria-label="Filter by status"
              value={statusFilter}
              onChange={(v) => setStatusFilter(v as StatusFilter)}
              data={[
                { value: 'all', label: `All (${counts.all})` },
                { value: 'active', label: `Active (${counts.active})` },
                { value: 'pending', label: `Pending (${counts.pending})` },
                { value: 'suspended', label: `Suspended (${counts.suspended})` }
              ]}
            />
          </ListToolbar>
        ) : null
      }
      error={error}
      loading={!items && !error}
      empty={
        items && items.length === 0 ? 'No users yet — sign in once to create the first row.' : null
      }
    >
      {rows && rows.length === 0 && (
        <NoMatches
          onClear={() => {
            search.setQuery('')
            setStatusFilter('all')
          }}
        />
      )}
      {rows && rows.length > 0 && (
        <table className="data-table">
          <thead>
            <tr>
              <SortTh sort={sort} column="email" label="Email" />
              <SortTh sort={sort} column="name" label="Name" />
              <SortTh sort={sort} column="idp" label="IdP" />
              <SortTh sort={sort} column="role" label="Role" />
              <SortTh sort={sort} column="status" label="Status" />
              <SortTh sort={sort} column="teams" label="Teams" />
              <SortTh sort={sort} column="credentialCount" label="Creds" />
              <SortTh sort={sort} column="lastSeenAt" label="Last seen" />
            </tr>
          </thead>
          <tbody>
            {rows.map((u) => (
              <tr key={u.id} {...clickableRow(() => open(u.id))}>
                <td style={{ fontWeight: 500 }}>{u.email}</td>
                <td className="text-muted">{u.name ?? '—'}</td>
                <td className="text-muted">{u.idp}</td>
                <td>
                  <Badge
                    color={u.role === 'admin' ? 'violet' : 'gray'}
                    variant={u.role === 'admin' ? 'filled' : 'light'}
                  >
                    {u.role}
                  </Badge>
                </td>
                <td>
                  <StatusBadge status={u.status} />
                </td>
                <td className="text-muted">{teamLabel(u) || '—'}</td>
                <td className="text-muted">{u.credentialCount}</td>
                <td className="text-muted">{relativeTime(u.lastSeenAt)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </ListPageShell>
  )
}

const STATUS_COLOR: Record<UserStatus, string> = {
  active: 'green',
  pending: 'yellow',
  suspended: 'red'
}

export function StatusBadge({ status }: { status: UserStatus }) {
  return (
    <Badge color={STATUS_COLOR[status]} variant={status === 'active' ? 'light' : 'filled'}>
      {status}
    </Badge>
  )
}

// ----- helpers -----------------------------------------------------------

/** Comma-joined team slugs — the Teams cell and its sort key share it. */
function teamLabel(u: AdminUserRow): string {
  return u.teams.map((t) => t.slug).join(', ')
}

export function explain(err: unknown): string {
  return explainBase(err, {
    403: 'Admin permission required.',
    404: 'User not found.',
    400: (e) => bodyMessage(e) ?? 'Server rejected the request.'
  })
}

