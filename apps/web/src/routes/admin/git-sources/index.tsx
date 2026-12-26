import { useState } from 'react'
import { Badge, Button, Group, Text } from '@mantine/core'
import { Fragment } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import type { AdminGitSourceRow } from '@ctxlayer/shared'
import { ListPageShell } from '../../../components/list-page-shell'
import { ListSearch, ListToolbar, NoMatches } from '../../../components/list-toolbar'
import { clickableRow } from '../../../lib/a11y'
import { fetchAdminGitConnections, fetchAdminGitSources, fetchProducts } from '../../../lib/api'
import { useListSearch } from '../../../lib/use-list-search'
import { useLoad } from '../../../lib/use-load'
import { PROVIDER_LABELS, explain, repoLabel, strategyLabel } from './helpers'
import { CreateConnectionModal } from '../git-connections/CreateConnectionModal'
import { CreateGitSourceModal } from './CreateGitSourceModal'

const connectionPath = (id: string) => `/app/admin/git-connections/${encodeURIComponent(id)}`

export function AdminGitSources() {
  const { data: items, error } = useLoad(fetchAdminGitSources, [], { explain })
  // Only for the "new repositories found" hint; the list works without it.
  const { data: connections } = useLoad(fetchAdminGitConnections, [], { explain })
  const newCount = (connectionId: string) =>
    connections?.find((c) => c.id === connectionId)?.discovery.newRepos.length ?? 0
  // Product names are cosmetic in the list — load failures are swallowed.
  const { data: products } = useLoad(fetchProducts, [], { onError: () => {} })
  // No column sort here: the rows are grouped under their connection.
  const search = useListSearch(items, (g) => [
    g.displayName,
    g.slug,
    repoLabel(g),
    g.branch,
    g.connectionName,
    PROVIDER_LABELS[g.provider]
  ])
  const rows = search.filtered
  const searching = search.query.trim() !== ''
  const [createOpen, setCreateOpen] = useState(false)
  const [newConnectionOpen, setNewConnectionOpen] = useState(false)
  // Connections without a repository have no row of their own to hang under.
  const emptyConnections = (connections ?? []).filter((c) => c.repos.length === 0)
  const nav = useNavigate()
  const open = (id: string) => nav(`/app/admin/git-sources/${encodeURIComponent(id)}`)

  const productName = (id: string | null) =>
    id ? (products?.find((p) => p.id === id)?.displayName ?? id) : '—'

  return (
    <>
      <ListPageShell
        title="Admin · Git repos"
        action={
          <Group gap="sm">
            <Button variant="default" onClick={() => setNewConnectionOpen(true)}>
              + New connection
            </Button>
            <Button onClick={() => setCreateOpen(true)}>+ New git source</Button>
          </Group>
        }
        toolbar={
          items && items.length > 0 ? (
            <ListToolbar shown={rows?.length} total={items.length} noun="repo">
              <ListSearch
                label="Search git repos"
                placeholder="Search by name, repo, branch or connection…"
                value={search.query}
                onChange={search.setQuery}
              />
            </ListToolbar>
          ) : null
        }
        error={error}
        loading={!items && !error}
        empty={
          items && items.length === 0 && emptyConnections.length === 0 ? (
            <>
              No git sources yet. Click <strong>+ New git source</strong> to mirror a repo's
              markdown into the doc library, or <strong>+ New connection</strong> to set up the
              sign-in first and pick repositories from a list.
            </>
          ) : null
        }
      >
        {rows && searching && rows.length === 0 && (
          <NoMatches onClear={() => search.setQuery('')} />
        )}
        {rows && (rows.length > 0 || (!searching && emptyConnections.length > 0)) && (
          <table className="data-table">
            <thead>
              <tr>
                <th>Display name</th>
                <th>Slug</th>
                <th>Provider</th>
                <th>Repo</th>
                <th>Branch</th>
                <th>Product</th>
                <th>Docs</th>
                <th>Last sync</th>
                <th>Enabled</th>
              </tr>
            </thead>
            <tbody>
              {groupByConnection(rows).map((group) => (
                <Fragment key={group.connectionId}>
                  {/* The connection: how the repos under it sign in. */}
                  <tr style={{ background: 'var(--surface-2, transparent)' }}>
                    <td colSpan={9}>
                      <Text fz="xs" c="dimmed" span>
                        Connection{' '}
                      </Text>
                      <Link
                        to={connectionPath(group.connectionId)}
                        style={{ fontWeight: 500 }}
                      >
                        {group.name}
                      </Link>
                      <Text fz="xs" c="dimmed" span>
                        {' '}
                        · {PROVIDER_LABELS[group.repos[0].provider]} ·{' '}
                        {strategyLabel(group.repos[0].readStrategy)}
                      </Text>
                      {newCount(group.connectionId) > 0 && (
                        <Badge ml="xs" size="sm" color="blue" variant="light">
                          {newCount(group.connectionId)} new to add
                        </Badge>
                      )}
                    </td>
                  </tr>
                  {group.repos.map((g) => (
                <tr key={g.id} {...clickableRow(() => open(g.id))}>
                  <td style={{ fontWeight: 500 }}>{g.displayName}</td>
                  <td className="text-muted">
                    <code>{g.slug}</code>
                  </td>
                  <td className="text-muted">{PROVIDER_LABELS[g.provider]}</td>
                  <td className="text-muted">
                    <code style={{ fontSize: 12 }}>{repoLabel(g)}</code>
                  </td>
                  <td className="text-muted">{g.branch}</td>
                  <td className="text-muted">{productName(g.productId)}</td>
                  <td className="text-muted">{g.docCount}</td>
                  <td>
                    <SyncBadge row={g} />
                  </td>
                  <td>
                    <Badge color={g.enabled ? 'green' : 'gray'} variant="light">
                      {g.enabled ? 'enabled' : 'disabled'}
                    </Badge>
                  </td>
                </tr>
                  ))}
                </Fragment>
              ))}
              {(searching ? [] : emptyConnections).map((c) => (
                <tr key={c.id} style={{ background: 'var(--surface-2, transparent)' }}>
                  <td colSpan={9}>
                    <Text fz="xs" c="dimmed" span>
                      Connection{' '}
                    </Text>
                    <Link to={connectionPath(c.id)} style={{ fontWeight: 500 }}>
                      {c.displayName}
                    </Link>
                    <Text fz="xs" c="dimmed" span>
                      {' '}
                      · {PROVIDER_LABELS[c.provider]} · {strategyLabel(c.readStrategy)} · no
                      repositories yet
                    </Text>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </ListPageShell>

      {newConnectionOpen && (
        <CreateConnectionModal
          onClose={() => setNewConnectionOpen(false)}
          onCreated={(id) => {
            setNewConnectionOpen(false)
            nav(connectionPath(id))
          }}
        />
      )}
      {createOpen && (
        <CreateGitSourceModal
          products={products}
          onClose={() => setCreateOpen(false)}
          onCreated={(id) => {
            setCreateOpen(false)
            open(id)
          }}
        />
      )}

    </>
  )
}

interface ConnectionGroup {
  connectionId: string
  name: string
  repos: [AdminGitSourceRow, ...AdminGitSourceRow[]]
}

/** Repos under their connection, connections in order of first appearance. */
export function groupByConnection(rows: AdminGitSourceRow[]): ConnectionGroup[] {
  const groups = new Map<string, ConnectionGroup>()
  for (const row of rows) {
    const group = groups.get(row.connectionId)
    if (group) group.repos.push(row)
    else {
      groups.set(row.connectionId, {
        connectionId: row.connectionId,
        name: row.connectionName || row.displayName,
        repos: [row]
      })
    }
  }
  return [...groups.values()]
}

function SyncBadge({ row }: { row: AdminGitSourceRow }) {
  if (!row.lastSyncStatus)
    return (
      <Badge variant="light" color="gray">
        never
      </Badge>
    )
  const color =
    row.lastSyncStatus === 'ok' ? 'green' : row.lastSyncStatus === 'partial' ? 'yellow' : 'red'
  return (
    <Badge variant="light" color={color} title={row.lastSyncError ?? undefined}>
      {row.lastSyncStatus}
    </Badge>
  )
}
