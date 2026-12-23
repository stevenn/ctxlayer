import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Alert, Group, Select, Stack, Text, TextInput, Title } from '@mantine/core'
import {
  USAGE_RANGE_LABEL,
  type AdminUsageResponse,
  type UsageLane,
  type UsageRange,
  type UsageTopUser
} from '@ctxlayer/shared'
import { fetchAdminUsage, searchUsers } from '../../lib/api'
import { explain as explainBase } from '../../lib/explain'
import { DailyBars, chartDaysForRange } from '../../components/usage/charts'
import {
  Panel,
  SummaryRow,
  sumDailyTotals,
  viewerOffsetSec,
  viewerTzLabel
} from '../../components/usage/summary'
import { ToolTable, UpstreamTable } from '../../components/usage/tables'
import { AsyncJobsTable } from '../../components/usage/async-jobs-table'
import { LanesTable } from '../../components/usage/lanes-table'
import { LaneFilter, laneClientsLabel, useUsageLane } from '../../components/usage/lane-filter'
import { useUsageRange } from '../../lib/use-usage-range'

/**
 * Admin org-wide usage dashboard. Hits `/api/admin/usage` which is
 * gated by requireAdmin. Adds a top-users leaderboard + optional
 * user / upstream / client-type (MCP lane) filters on top of the per-user
 * surface.
 *
 * Filters debounce at 300ms; range select reloads immediately.
 */

type Status =
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'ready'; data: AdminUsageResponse }

// Built from the shared range map so the options + order stay in sync.
const RANGE_OPTIONS = (Object.keys(USAGE_RANGE_LABEL) as UsageRange[]).map((r) => ({
  value: r,
  label: USAGE_RANGE_LABEL[r]
}))

type PickedUser = { id: string; email: string; name?: string | null }

export function AdminUsage() {
  const [range, setRange] = useUsageRange('admin')
  const [user, setUser] = useState<PickedUser | null>(null)
  const [upstreamId, setUpstreamId] = useState('')
  const [lane, setLane] = useUsageLane()
  const [status, setStatus] = useState<Status>({ kind: 'loading' })
  const ctrlRef = useRef<AbortController | null>(null)

  const load = useCallback(
    (opts: { range: UsageRange; userId: string; upstreamId: string; lane: UsageLane | null }) => {
      ctrlRef.current?.abort()
      const ctrl = new AbortController()
      ctrlRef.current = ctrl
      setStatus({ kind: 'loading' })
      fetchAdminUsage(
        {
          range: opts.range,
          userId: opts.userId || undefined,
          upstreamId: opts.upstreamId || undefined,
          lane: opts.lane ?? undefined
        },
        ctrl.signal
      ).then(
        (data) => {
          if (!ctrl.signal.aborted) setStatus({ kind: 'ready', data })
        },
        (err) => {
          if (ctrl.signal.aborted) return
          setStatus({ kind: 'error', message: explain(err) })
        }
      )
    },
    []
  )

  // Range + user select fire ~immediately; the upstream text filter debounces.
  useEffect(() => {
    const t = setTimeout(
      () => load({ range, userId: user?.id ?? '', upstreamId: upstreamId.trim(), lane }),
      300
    )
    return () => clearTimeout(t)
  }, [range, user, upstreamId, lane, load])

  useEffect(() => () => ctrlRef.current?.abort(), [])

  return (
    <Stack gap="lg">
      <Group justify="space-between" align="center" wrap="wrap" gap="md">
        <Title order={2} fz={20} fw={600}>
          Admin · Usage
        </Title>
        <Group gap="xs" wrap="wrap">
          <Select
            size="xs"
            data={RANGE_OPTIONS}
            value={range}
            onChange={(v) => v && setRange(v as UsageRange)}
            w={150}
            allowDeselect={false}
          />
          <LaneFilter value={lane} onChange={setLane} />
          <UserPicker value={user} onChange={setUser} />
          <TextInput
            size="xs"
            aria-label="Filter by upstream id"
            placeholder="Filter by upstream id"
            value={upstreamId}
            onChange={(e) => setUpstreamId(e.currentTarget.value)}
            w={200}
          />
        </Group>
      </Group>

      {status.kind === 'error' && (
        <Alert color="red" variant="light" radius="sm">
          {status.message}
        </Alert>
      )}
      {status.kind === 'loading' && <Text c="dimmed">Loading…</Text>}

      {status.kind === 'ready' && (
        <AdminUsageBody
          data={status.data}
          range={range}
          filterUserEmail={user?.email ?? ''}
          filterUpstreamId={upstreamId.trim()}
          filterLane={lane}
        />
      )}
    </Stack>
  )
}

const pickedLabel = (u: PickedUser) => (u.name ? `${u.name} · ${u.email}` : u.email)

/**
 * Admin per-user filter: type a name or email, pick a match. Searches
 * `/api/users` with a short debounce; keeps the selected user in the option
 * list so its label still renders after the search box is cleared.
 */
function UserPicker({
  value,
  onChange
}: {
  value: PickedUser | null
  onChange: (u: PickedUser | null) => void
}) {
  const [search, setSearch] = useState('')
  const [results, setResults] = useState<PickedUser[]>([])

  useEffect(() => {
    const q = search.trim()
    if (q.length < 2) {
      setResults([])
      return
    }
    const ctrl = new AbortController()
    const t = setTimeout(() => {
      searchUsers(q, ctrl.signal).then(
        // Someone without an account has no usage to show.
        (rows) => setResults(rows.flatMap((r) => (r.id ? [{ ...r, id: r.id }] : []))),
        () => {}
      )
    }, 250)
    return () => {
      clearTimeout(t)
      ctrl.abort()
    }
  }, [search])

  const data = useMemo(() => {
    const opts = results.map((u) => ({ value: u.id, label: pickedLabel(u) }))
    if (value && !opts.some((o) => o.value === value.id)) {
      opts.unshift({ value: value.id, label: pickedLabel(value) })
    }
    return opts
  }, [results, value])

  return (
    <Select
      size="xs"
      w={240}
      aria-label="Filter by user"
      placeholder="Filter by user"
      searchable
      clearable
      data={data}
      value={value?.id ?? null}
      searchValue={search}
      onSearchChange={setSearch}
      onChange={(id) => {
        if (!id) {
          onChange(null)
          return
        }
        const u = results.find((r) => r.id === id) ?? value
        onChange(u ?? null)
      }}
      nothingFoundMessage={search.trim().length < 2 ? 'Type a name or email…' : 'No matches'}
    />
  )
}

function AdminUsageBody({
  data,
  range,
  filterUserEmail,
  filterUpstreamId,
  filterLane
}: {
  data: AdminUsageResponse
  range: UsageRange
  filterUserEmail: string
  filterUpstreamId: string
  filterLane: UsageLane | null
}) {
  const totals = sumDailyTotals(data.dailyTotals)
  const offsetSec = viewerOffsetSec()
  const chartDays = chartDaysForRange(range, data.dailyTotals, offsetSec)

  return (
    <Stack gap="xl">
      <SummaryRow totals={totals} />

      {(filterUserEmail || filterUpstreamId || filterLane) && (
        <Text fz="xs" c="dimmed">
          Filtered to {filterLane && <strong>{laneClientsLabel(filterLane)}</strong>}
          {filterLane && filterUserEmail && ' · '}
          {filterUserEmail && (
            <>
              user <strong>{filterUserEmail}</strong>
            </>
          )}
          {(filterLane || filterUserEmail) && filterUpstreamId && ' · '}
          {filterUpstreamId && (
            <>
              upstream <code>{filterUpstreamId}</code>
            </>
          )}
          .
          {filterLane &&
            ' Per-client-type figures come from the detailed call log, which is kept for 30 days — a longer range shows the last 30 days only.'}
        </Text>
      )}

      <Panel
        title="Daily activity"
        subtitle={`Request (violet) + response (blue) tokens per local day · ${viewerTzLabel()}. Red dot = day had errors.`}
      >
        {totals.calls === 0 ? (
          <Text c="dimmed" fz="sm">
            No tool calls in this period yet.
          </Text>
        ) : (
          <DailyBars rows={data.dailyTotals} daysBack={chartDays} offsetSec={offsetSec} />
        )}
      </Panel>

      <Panel
        title="Protocol lanes"
        subtitle="Which MCP lane served each tool call: the session lane (2025-era clients) or the stateless lane (protocol 2026-07-28). Last 30 days at most. Hover a client for its users and last call."
      >
        <LanesTable lanes={data.lanes} />
      </Panel>

      <Panel
        title="Async jobs"
        subtitle={
          "Submit→poll runs for tools that exceed interactive client request timeouts (e.g. Driver's gather_task_context). Background run time = the real upstream call." +
          (filterLane ? ' Not narrowed by client type: jobs are not recorded per client type.' : '')
        }
      >
        <AsyncJobsTable summary={data.asyncSummary} jobs={data.asyncJobs} showUser />
      </Panel>
      <Panel title="Top users">
        <UserTable rows={data.topUsers} />
      </Panel>
      <Panel title="Top tools">
        <ToolTable rows={data.topTools} showResilience />
      </Panel>
      <Panel title="Top upstreams">
        <UpstreamTable rows={data.topUpstreams} showResilience />
      </Panel>
    </Stack>
  )
}

function UserTable({ rows }: { rows: UsageTopUser[] }) {
  if (rows.length === 0) {
    return (
      <Text c="dimmed" fz="sm">
        No user activity in this window.
      </Text>
    )
  }
  return (
    <table className="data-table">
      <thead>
        <tr>
          <th>User</th>
          <th style={{ textAlign: 'right' }}>Calls</th>
          <th style={{ textAlign: 'right' }}>Req tokens</th>
          <th style={{ textAlign: 'right' }}>Resp tokens</th>
          <th style={{ textAlign: 'right' }}>Errors</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.userId}>
            <td>
              <div style={{ fontWeight: 500 }}>{r.email ?? <em>unknown</em>}</div>
              <Text component="div" fz="xs" c="dimmed">
                <code>{r.userId}</code>
              </Text>
            </td>
            <td style={{ textAlign: 'right' }}>{r.calls.toLocaleString()}</td>
            <td className="text-muted" style={{ textAlign: 'right' }}>
              {r.reqTokens.toLocaleString()}
            </td>
            <td className="text-muted" style={{ textAlign: 'right' }}>
              {r.respTokens.toLocaleString()}
            </td>
            <td
              style={{
                textAlign: 'right',
                color: r.errors > 0 ? 'var(--mantine-color-red-6)' : undefined
              }}
            >
              {r.errors.toLocaleString()}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

function explain(err: unknown): string {
  return explainBase(err, {
    403: 'Admin permission required.'
  })
}
