import { Fragment, useEffect, useState } from 'react'
import { Badge, Button, Code, Group, Stack, Text, TextInput } from '@mantine/core'
import type { AuditLogEntry } from '@ctxlayer/shared'
import { KV } from '../../components/admin-bits'
import {
  DetailRow,
  ExpandCell,
  expandableRow,
  useExpandedRows
} from '../../components/expand-row'
import { ListPageShell } from '../../components/list-page-shell'
import { ListToolbar } from '../../components/list-toolbar'
import { PageState } from '../../components/page-state'
import { fetchAdminAudit } from '../../lib/api'
import { explain as explainBase } from '../../lib/explain'
import { absDateTime, relativeTime } from '../../lib/time'
import { usePagedLoad } from '../../lib/use-paged-load'

/**
 * Admin · Audit log viewer.
 *
 * Newest-first cursor-paginated table. Filters are applied server-side
 * (action prefix + actor id) and are debounced so each keystroke
 * doesn't fire a round-trip — which is also why this list has no column
 * sort: the server pages it newest-first. A row opens in place with its
 * `meta` JSON pretty-printed for the full story.
 */

const PAGE_SIZE = 50

export function AdminAudit() {
  const [actionFilter, setActionFilter] = useState('')
  const [actorFilter, setActorFilter] = useState('')
  const expanded = useExpandedRows()

  // Debounced copies of the filters (300ms) — they drive the hook's deps,
  // so each keystroke doesn't fire a round-trip. Settling on unchanged
  // values is a no-op (Object.is bail-out), so no spurious refetch.
  const [debouncedAction, setDebouncedAction] = useState('')
  const [debouncedActor, setDebouncedActor] = useState('')
  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedAction(actionFilter.trim())
      setDebouncedActor(actorFilter.trim())
    }, 300)
    return () => clearTimeout(t)
  }, [actionFilter, actorFilter])

  const { status, loadMore } = usePagedLoad<AuditLogEntry, number>(
    async ({ cursor, limit }, signal) => {
      const page = await fetchAdminAudit(
        {
          action: debouncedAction || undefined,
          actor: debouncedActor || undefined,
          limit,
          before: cursor ?? undefined
        },
        signal
      )
      return { items: page.entries, next: page.nextBefore }
    },
    [debouncedAction, debouncedActor],
    { pageSize: PAGE_SIZE, explain }
  )

  const filtering = !!(actionFilter || actorFilter)

  return (
    <ListPageShell
      title="Admin · Audit log"
      toolbar={
        <ListToolbar>
          <TextInput
            size="xs"
            type="search"
            aria-label="Filter by action prefix"
            placeholder="Action prefix (e.g. doc., user., upstream.)"
            value={actionFilter}
            onChange={(e) => setActionFilter(e.currentTarget.value)}
            w={260}
          />
          <TextInput
            size="xs"
            type="search"
            aria-label="Filter by actor id or email"
            placeholder="Actor id or email"
            value={actorFilter}
            onChange={(e) => setActorFilter(e.currentTarget.value)}
            w={220}
          />
        </ListToolbar>
      }
      error={status.kind === 'error' ? status.message : null}
      loading={status.kind === 'loading'}
    >
      {status.kind === 'ready' && status.items.length === 0 && (
        <PageState mood="empty" compact>
          {filtering
            ? 'No audit entries match these filters. Clear them to see everything.'
            : 'Nothing has been logged yet.'}
        </PageState>
      )}

      {status.kind === 'ready' && status.items.length > 0 && (
        <>
          <table className="data-table">
            <thead>
              <tr>
                <th className="cell-expand" aria-label="Details" />
                <th style={{ width: 150 }}>When</th>
                <th>Action</th>
                <th>Actor</th>
                <th>Target</th>
                <th>Summary</th>
              </tr>
            </thead>
            <tbody>
              {status.items.map((e) => {
                const open = expanded.isOpen(e.id)
                return (
                  <Fragment key={e.id}>
                    <tr {...expandableRow(open, () => expanded.toggle(e.id))}>
                      <ExpandCell open={open} />
                      <td className="text-muted" title={absDateTime(e.ts)}>
                        {relativeTime(e.ts)}
                      </td>
                      <td>
                        <ActionBadge action={e.action} />
                      </td>
                      <td className="text-muted">{e.actorEmail ?? e.actorId ?? '—'}</td>
                      <td className="text-muted">
                        {e.target ? <code style={{ fontSize: 11 }}>{e.target}</code> : '—'}
                      </td>
                      <td className="text-muted" style={{ maxWidth: 360 }}>
                        <MetaSummary meta={e.meta} />
                      </td>
                    </tr>
                    {open && (
                      <DetailRow colSpan={6}>
                        <EntryDetail entry={e} />
                      </DetailRow>
                    )}
                  </Fragment>
                )
              })}
            </tbody>
          </table>

          <Group justify="center" mt="md">
            {status.next !== null ? (
              <Button variant="default" size="xs" onClick={loadMore} loading={status.loadingMore}>
                Load more
              </Button>
            ) : (
              <Text fz="xs" c="dimmed">
                End of log ({status.items.length} entr
                {status.items.length === 1 ? 'y' : 'ies'}).
              </Text>
            )}
          </Group>
        </>
      )}

    </ListPageShell>
  )
}

// ----- Opened row ---------------------------------------------------------

function EntryDetail({ entry }: { entry: AuditLogEntry }) {
  const metaJson = entry.meta != null ? JSON.stringify(entry.meta, null, 2) : null
  return (
    <Stack gap={4}>
      <KV k="When" v={absDateTime(entry.ts)} />
      <KV
        k="Actor"
        v={
          <>
            {entry.actorEmail ?? 'unknown email'}
            {entry.actorId && (
              <Text component="span" fz="xs" c="dimmed">
                {' '}
                <code>{entry.actorId}</code>
              </Text>
            )}
          </>
        }
      />
      <KV k="Target" v={entry.target ? <code>{entry.target}</code> : '—'} />
      <KV k="Entry id" v={<code>{entry.id}</code>} />
      {metaJson ? (
        <Code block mt={6} style={{ fontSize: 12, whiteSpace: 'pre-wrap' }}>
          {metaJson}
        </Code>
      ) : (
        <KV k="Meta" v="—" />
      )}
    </Stack>
  )
}

// ----- bits --------------------------------------------------------------

function ActionBadge({ action }: { action: string }) {
  const prefix = action.split('.')[0] ?? action
  const color = colorForPrefix(prefix)
  return (
    <Badge
      color={color}
      variant="light"
      size="sm"
      style={{ fontFamily: 'var(--mantine-font-family-monospace, monospace)' }}
    >
      {action}
    </Badge>
  )
}

function colorForPrefix(prefix: string): string {
  switch (prefix) {
    case 'user':
      return 'violet'
    case 'doc':
      return 'blue'
    case 'folder':
      return 'cyan'
    case 'upstream':
      return 'orange'
    case 'git_source':
      return 'lime'
    case 'team':
      return 'teal'
    case 'product':
      return 'grape'
    case 'role':
      return 'indigo'
    case 'credential':
      return 'red'
    default:
      return 'gray'
  }
}

function MetaSummary({ meta }: { meta: unknown }) {
  if (meta == null) return <span>—</span>
  if (typeof meta !== 'object') return <span>{String(meta)}</span>
  const entries = Object.entries(meta as Record<string, unknown>)
  if (entries.length === 0) return <span>{'{}'}</span>
  // First couple of keys give the reader the gist; opening the row shows
  // the full JSON.
  const preview = entries
    .slice(0, 3)
    .map(([k, v]) => `${k}=${formatScalar(v)}`)
    .join(' · ')
  const more = entries.length > 3 ? ` (+${entries.length - 3})` : ''
  return (
    <span style={{ fontFamily: 'var(--mantine-font-family-monospace, monospace)', fontSize: 11 }}>
      {preview}
      {more}
    </span>
  )
}

function formatScalar(v: unknown): string {
  if (v === null) return 'null'
  if (typeof v === 'string') {
    return v.length > 32 ? `"${v.slice(0, 30)}…"` : `"${v}"`
  }
  if (typeof v === 'number' || typeof v === 'boolean') return String(v)
  if (Array.isArray(v)) return `[${v.length}]`
  if (typeof v === 'object') return '{…}'
  return String(v)
}

function explain(err: unknown): string {
  return explainBase(err, {
    403: 'Admin permission required.',
    400: (e) => {
      const body = e.body as { hint?: string } | null
      return (body && typeof body.hint === 'string' && body.hint) || 'Bad request.'
    }
  })
}
