import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Badge, Code, Select, Stack } from '@mantine/core'
import { USAGE_RANGE_LABEL, type AdminJobsResponse, type JobRunRow, type UsageRange } from '@ctxlayer/shared'
import { KV, SortTh } from '../../components/admin-bits'
import {
  DetailRow,
  ExpandCell,
  expandableRow,
  useExpandedRows
} from '../../components/expand-row'
import { ListPageShell } from '../../components/list-page-shell'
import { ListSearch, ListToolbar, NoMatches } from '../../components/list-toolbar'
import { PageState } from '../../components/page-state'
import { RunTimeline } from '../../components/jobs/run-timeline'
import { Panel } from '../../components/usage/summary'
import { fetchAdminJobs } from '../../lib/api'
import { explain } from '../../lib/explain'
import { absDateTime, relativeTime } from '../../lib/time'
import { useListSearch } from '../../lib/use-list-search'
import { useTableSort } from '../../lib/use-table-sort'
import { useUsageRange } from '../../lib/use-usage-range'

/**
 * Admin · Jobs — execution history of the recurring batch jobs (cron
 * tasks + per-repo git-sync runs) from the `job_runs` ledger. The
 * timeline shows cadence + status per task; the table below is the
 * drill-down: a row (or a mark on the timeline) opens in place with the
 * full summary and error.
 */

const RANGE_OPTIONS = (Object.keys(USAGE_RANGE_LABEL) as UsageRange[]).map((r) => ({
  value: r,
  label: USAGE_RANGE_LABEL[r]
}))

type Status =
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'ready'; data: AdminJobsResponse }

export function AdminJobs() {
  const [range, setRange] = useUsageRange('jobs')
  const [task, setTask] = useState<string>('all')
  const [status, setStatus] = useState<Status>({ kind: 'loading' })
  const expanded = useExpandedRows()
  const ctrlRef = useRef<AbortController | null>(null)

  const load = useCallback((r: UsageRange) => {
    ctrlRef.current?.abort()
    const ctrl = new AbortController()
    ctrlRef.current = ctrl
    setStatus({ kind: 'loading' })
    fetchAdminJobs({ range: r }, ctrl.signal).then(
      (data) => {
        if (!ctrl.signal.aborted) setStatus({ kind: 'ready', data })
      },
      (err) => {
        if (ctrl.signal.aborted) return
        setStatus({ kind: 'error', message: explain(err) })
      }
    )
  }, [])

  useEffect(() => {
    load(range)
    return () => ctrlRef.current?.abort()
  }, [range, load])

  const runs = status.kind === 'ready' ? status.data.runs : []
  const taskOptions = useMemo(() => {
    const present = [...new Set(runs.map((r) => r.task))].sort()
    return [{ value: 'all', label: 'All types' }, ...present.map((t) => ({ value: t, label: t }))]
  }, [runs])
  const ofTask = useMemo(
    () => (task === 'all' ? runs : runs.filter((r) => r.task === task)),
    [runs, task]
  )
  const search = useListSearch(ofTask, (r) => [
    r.task,
    r.status,
    r.error,
    r.summary ? JSON.stringify(r.summary) : null
  ])
  const sort = useTableSort(
    search.filtered,
    {
      startedAt: (r) => r.startedAt,
      task: (r) => r.task,
      durationMs: (r) => r.durationMs,
      status: (r) => r.status
    },
    { key: 'startedAt', descFirst: ['startedAt', 'durationMs'] }
  )
  const rows = sort.sorted ?? []

  // A mark on the timeline opens its run in the table and brings it into view.
  const showRun = (run: JobRunRow) => {
    expanded.show(run.id)
    requestAnimationFrame(() =>
      document.getElementById(`run-${run.id}`)?.scrollIntoView({ block: 'center', behavior: 'smooth' })
    )
  }

  return (
    <ListPageShell
      title="Admin · Jobs"
      toolbar={
        <ListToolbar shown={rows.length} total={runs.length} noun="run">
          <ListSearch
            label="Search runs"
            placeholder="Search by task, status or summary…"
            value={search.query}
            onChange={search.setQuery}
          />
          <Select
            size="xs"
            data={taskOptions}
            value={task}
            onChange={(v) => setTask(v ?? 'all')}
            w={170}
            allowDeselect={false}
            aria-label="Filter by job type"
          />
          <Select
            size="xs"
            data={RANGE_OPTIONS}
            value={range}
            onChange={(v) => v && setRange(v as UsageRange)}
            w={150}
            allowDeselect={false}
            aria-label="Period"
          />
        </ListToolbar>
      }
      error={status.kind === 'error' ? status.message : null}
      loading={status.kind === 'loading'}
    >
      {status.kind === 'ready' && (
        <Stack gap="lg">
          <Panel
            title="Run timeline"
            subtitle="One lane per job, one mark per run. Hover a mark for its summary; click to open it below."
          >
            <RunTimeline runs={rows} range={range} onSelect={showRun} />
          </Panel>

          <Panel title="Runs" subtitle="Newest first. Open a row for the full summary and error.">
            {runs.length === 0 ? (
              <PageState mood="empty" compact>
                No runs recorded in this period.
              </PageState>
            ) : rows.length === 0 ? (
              <NoMatches
                onClear={() => {
                  search.setQuery('')
                  setTask('all')
                }}
              />
            ) : (
              <table className="data-table">
                <thead>
                  <tr>
                    <th className="cell-expand" aria-label="Details" />
                    <SortTh sort={sort} column="startedAt" label="When" />
                    <SortTh sort={sort} column="task" label="Task" />
                    <SortTh sort={sort} column="durationMs" label="Duration" />
                    <SortTh sort={sort} column="status" label="Status" />
                    <th>Summary</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => {
                    const open = expanded.isOpen(r.id)
                    return (
                      <Fragment key={r.id}>
                        <tr id={`run-${r.id}`} {...expandableRow(open, () => expanded.toggle(r.id))}>
                          <ExpandCell open={open} />
                          <td className="text-muted" title={absDateTime(r.startedAt)}>
                            {relativeTime(r.startedAt)}
                          </td>
                          <td>
                            <Badge
                              variant="light"
                              size="sm"
                              color="gray"
                              style={{ fontFamily: 'var(--mantine-font-family-monospace, monospace)' }}
                            >
                              {r.task}
                            </Badge>
                          </td>
                          <td className="text-muted">{formatDuration(r.durationMs)}</td>
                          <td>
                            <StatusBadge status={r.status} />
                          </td>
                          <td
                            className="text-muted"
                            style={{
                              maxWidth: 380,
                              fontFamily: 'var(--mantine-font-family-monospace, monospace)',
                              fontSize: 11
                            }}
                          >
                            {r.error ? truncate(r.error, 80) : summaryPreview(r.summary)}
                          </td>
                        </tr>
                        {open && (
                          <DetailRow colSpan={6}>
                            <RunDetail run={r} />
                          </DetailRow>
                        )}
                      </Fragment>
                    )
                  })}
                </tbody>
              </table>
            )}
          </Panel>
        </Stack>
      )}
    </ListPageShell>
  )
}

function StatusBadge({ status }: { status: JobRunRow['status'] }) {
  const color = status === 'ok' ? 'green' : status === 'partial' ? 'yellow' : 'red'
  return (
    <Badge color={color} variant="light" size="sm">
      {status}
    </Badge>
  )
}

function RunDetail({ run }: { run: JobRunRow }) {
  return (
    <Stack gap={4}>
      <KV k="Started" v={`${absDateTime(run.startedAt)} · took ${formatDuration(run.durationMs)}`} />
      <KV k="Run id" v={<code>{run.id}</code>} />
      {run.summary ? (
        <Code block mt={6} style={{ fontSize: 12, whiteSpace: 'pre-wrap' }}>
          {JSON.stringify(run.summary, null, 2)}
        </Code>
      ) : (
        <KV k="Summary" v="None recorded." />
      )}
      {run.error && (
        <Code block mt={6} color="red" style={{ fontSize: 12, whiteSpace: 'pre-wrap' }}>
          {run.error}
        </Code>
      )}
    </Stack>
  )
}

function summaryPreview(summary: Record<string, unknown> | null): string {
  if (!summary) return '—'
  const parts = Object.entries(summary)
    .slice(0, 4)
    .map(([k, v]) => `${k}=${typeof v === 'object' ? JSON.stringify(v) : String(v)}`)
  const more = Object.keys(summary).length > 4 ? ` (+${Object.keys(summary).length - 4})` : ''
  return parts.join(' · ') + more
}

function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`
  return `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)}s`
}

function truncate(s: string, n: number): string {
  return s.length > n ? `${s.slice(0, n - 1)}…` : s
}
