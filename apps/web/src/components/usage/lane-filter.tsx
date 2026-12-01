import { Select } from '@mantine/core'
import { useLocalStorage } from '@mantine/hooks'
import { USAGE_LANES, type UsageLane } from '@ctxlayer/shared'

/**
 * "Which clients" filter for the admin usage views: everything, or only the
 * calls served by one MCP lane — session-based clients (2025-era, one
 * Durable Object per MCP session) vs stateless clients (protocol
 * 2026-07-28). `null` means all clients, including calls recorded before
 * the lane was tracked.
 */

const ALL = 'all'
const OPTIONS = [
  { value: ALL, label: 'All clients' },
  { value: 'session', label: 'Session-based clients' },
  { value: 'stateless', label: 'Stateless clients' }
]

const isLane = (v: unknown): v is UsageLane => (USAGE_LANES as readonly unknown[]).includes(v)

/** Short name of a lane's clients, for captions ("session-based clients"). */
export function laneClientsLabel(lane: UsageLane): string {
  return lane === 'session' ? 'session-based clients' : 'stateless clients'
}

/**
 * The selection, persisted so Admin · Usage and Admin · Errors share it
 * (like the time range) and it survives a reload. Reads synchronously on
 * mount so the first fetch already carries it.
 */
export function useUsageLane() {
  return useLocalStorage<UsageLane | null>({
    key: 'ctx-usage-lane:admin',
    defaultValue: null,
    getInitialValueInEffect: false,
    deserialize: (raw) => {
      if (raw === undefined) return null
      try {
        const parsed: unknown = JSON.parse(raw)
        return isLane(parsed) ? parsed : null
      } catch {
        return null
      }
    }
  })
}

export function LaneFilter({
  value,
  onChange
}: {
  value: UsageLane | null
  onChange: (lane: UsageLane | null) => void
}) {
  return (
    <Select
      size="xs"
      aria-label="Filter by client type"
      data={OPTIONS}
      value={value ?? ALL}
      onChange={(v) => onChange(isLane(v) ? v : null)}
      w={190}
      allowDeselect={false}
    />
  )
}
