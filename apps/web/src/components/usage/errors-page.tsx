import { useCallback, useEffect, useRef, useState } from 'react'
import { Alert, Group, Select, Stack, Text, Title } from '@mantine/core'
import {
  USAGE_RANGE_LABEL,
  type UsageErrorsResponse,
  type UsageLane,
  type UsageRange
} from '@ctxlayer/shared'
import { explain } from '../../lib/explain'
import { useUsageRange } from '../../lib/use-usage-range'
import { ErrorsTable } from './errors-table'
import { LaneFilter, useUsageLane } from './lane-filter'
import { Panel } from './summary'

/**
 * Shared body for the two Errors pages (/app/errors and /app/admin/errors).
 * The list used to be a panel inside the Usage dashboards; it cluttered the
 * screen and grew every dashboard payload, so it now has its own menu item
 * fed by the dedicated `/errors` endpoints. The range selection shares the
 * sibling usage dashboard's stored value (same `useUsageRange` scope), so
 * flipping between Usage and Errors keeps one consistent window. The admin
 * page (`showLane`) also gets the client-type filter, shared with Admin ·
 * Usage the same way.
 */

const RANGE_OPTIONS = (Object.keys(USAGE_RANGE_LABEL) as UsageRange[]).map((r) => ({
  value: r,
  label: USAGE_RANGE_LABEL[r]
}))

type Status =
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'ready'; data: UsageErrorsResponse }

export function ErrorsPage({
  title,
  subtitle,
  scope,
  showUser,
  showLane,
  fetchErrors
}: {
  title: string
  subtitle: string
  scope: 'personal' | 'admin'
  showUser?: boolean
  showLane?: boolean
  fetchErrors: (
    opts: { range?: UsageRange; lane?: UsageLane },
    signal?: AbortSignal
  ) => Promise<UsageErrorsResponse>
}) {
  const [range, setRange] = useUsageRange(scope)
  // Only the admin page filters by lane; the personal page ignores the
  // stored admin selection.
  const [storedLane, setLane] = useUsageLane()
  const lane = showLane ? storedLane : null
  const [status, setStatus] = useState<Status>({ kind: 'loading' })
  const ctrlRef = useRef<AbortController | null>(null)

  const load = useCallback(
    (r: UsageRange, l: UsageLane | null) => {
      ctrlRef.current?.abort()
      const ctrl = new AbortController()
      ctrlRef.current = ctrl
      setStatus({ kind: 'loading' })
      fetchErrors({ range: r, lane: l ?? undefined }, ctrl.signal).then(
        (data) => {
          if (!ctrl.signal.aborted) setStatus({ kind: 'ready', data })
        },
        (err) => {
          if (ctrl.signal.aborted) return
          setStatus({ kind: 'error', message: explain(err) })
        }
      )
    },
    [fetchErrors]
  )

  useEffect(() => {
    load(range, lane)
    return () => ctrlRef.current?.abort()
  }, [range, lane, load])

  return (
    <Stack gap="lg">
      <Group justify="space-between" align="center" wrap="nowrap">
        <Title order={2} fz={20} fw={600}>
          {title}
        </Title>
        <Group gap="xs" wrap="nowrap">
          <Select
            size="xs"
            data={RANGE_OPTIONS}
            value={range}
            onChange={(v) => v && setRange(v as UsageRange)}
            w={150}
            allowDeselect={false}
          />
          {showLane && <LaneFilter value={lane} onChange={setLane} />}
        </Group>
      </Group>

      {status.kind === 'error' && (
        <Alert color="red" variant="light" radius="sm">
          {status.message}
        </Alert>
      )}

      {status.kind === 'loading' && <Text c="dimmed">Loading…</Text>}

      {status.kind === 'ready' && (
        <Panel title="Failed tool calls" subtitle={subtitle}>
          <ErrorsTable
            rows={status.data.errors}
            range={range}
            showUser={showUser}
            showLane={showLane}
          />
        </Panel>
      )}
    </Stack>
  )
}
