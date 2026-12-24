import { useMemo, useState } from 'react'
import { Badge, Group, Select, Text } from '@mantine/core'
import type { UsageErrorCode, UsageErrorRow, UsageRange } from '@ctxlayer/shared'
import { laneColor, laneLabel } from './lanes-table'
import { UserCell } from './user-cell'

/**
 * Per-error drill-down for the usage dashboards. Renders the raw
 * `recentErrors` rows (status <> 'ok') the API returns alongside the
 * rollups — one row per failed tool call, most-recent first. Always
 * rendered so the panel reads like Top tools / Top upstreams; shows a
 * note when there's nothing to list. Two client-side filters (type +
 * origin) narrow what's already loaded, no refetch.
 *
 * Detail comes from `usage_events`, which retains 30 days, so when the
 * range dropdown asks for longer we caption that the totals count
 * further back than the rows listed here.
 */

// Keyed by the shared `UsageErrorCode` union, so adding a class server-side
// without giving it a label/colour here is a COMPILE error rather than a
// silent fall-through to the raw slug with an undefined colour. Lookups still
// take a plain string: `UsageErrorRow.code` is deliberately loose so a newer
// worker's response can't fail an older SPA's parse.
const CODE_LABEL: Record<UsageErrorCode, string> = {
  timeout: 'Timeout',
  upstream_5xx: 'Upstream 5xx',
  upstream_4xx: 'Upstream 4xx',
  upstream_auth: 'Auth',
  upstream_unreachable: 'Unreachable',
  upstream_error: 'Upstream error',
  local_error: 'Local error',
  // GitHub org-access 403s the proxy replaces with a first-party nudge
  // (mcp/github-nudges.ts githubOrgAccessNudge) — grouped as one family below.
  saml_sso_required: 'SAML SSO',
  org_ip_allow_list: 'IP allow list',
  org_oauth_app_restricted: 'OAuth app',
  // The caller's own upstream authorization is dead/removed (A6 gate).
  credential_revoked: 'Reauth needed'
}

const CODE_COLOR: Record<UsageErrorCode, string> = {
  timeout: 'yellow',
  upstream_5xx: 'red',
  upstream_4xx: 'orange',
  upstream_auth: 'red',
  upstream_unreachable: 'grape',
  upstream_error: 'gray',
  local_error: 'blue',
  // One shared hue so the org-access family reads as a group at a glance.
  saml_sso_required: 'violet',
  org_ip_allow_list: 'violet',
  org_oauth_app_restricted: 'violet',
  credential_revoked: 'pink'
}

function codeLabel(code: string): string {
  return (CODE_LABEL as Record<string, string>)[code] ?? code
}

// Origin is derived from the row, not stored: a built-in/ctxlayer-side
// call has no upstream id, anything else involved a remote upstream.
function locusOf(row: UsageErrorRow): 'local' | 'remote' {
  return row.upstreamId === '' ? 'local' : 'remote'
}

function fmtTime(tsSec: number): string {
  try {
    return new Date(tsSec * 1000).toLocaleString()
  } catch {
    return String(tsSec)
  }
}

// Ranges longer than the 30-day raw retention — detail can't reach back
// as far as the rollup counts, so we caption the gap.
const EXCEEDS_RETENTION = new Set<UsageRange>(['90d', 'all'])

export function ErrorsTable({
  rows = [],
  range,
  showUser = false,
  showLane = false
}: {
  rows?: UsageErrorRow[]
  range: UsageRange
  // Admin dashboards set this to attribute each failure to its caller; the
  // personal view leaves it off (every row is the viewer).
  showUser?: boolean
  // Admin dashboards set this to show which MCP lane served the failed call
  // (plus a lane filter), so an error spike can be pinned to one lane.
  showLane?: boolean
}) {
  const [code, setCode] = useState<string>('all')
  const [locus, setLocus] = useState<string>('all')
  const [lane, setLane] = useState<string>('all')

  // Lanes present in these rows; rows that predate lane tracking are 'unknown'.
  const laneOptions = useMemo(() => {
    const present = Array.from(new Set(rows.map((r) => r.lane ?? 'unknown'))).sort()
    return [
      { value: 'all', label: 'All lanes' },
      ...present.map((l) => ({ value: l, label: laneLabel(l === 'unknown' ? null : l) }))
    ]
  }, [rows])

  const codeOptions = useMemo(() => {
    const present = Array.from(new Set(rows.map((r) => r.code))).sort()
    return [
      { value: 'all', label: 'All types' },
      ...present.map((c) => ({ value: c, label: codeLabel(c) }))
    ]
  }, [rows])

  const filtered = useMemo(
    () =>
      rows.filter(
        (r) =>
          (code === 'all' || r.code === code) &&
          (locus === 'all' || locusOf(r) === locus) &&
          (lane === 'all' || (r.lane ?? 'unknown') === lane)
      ),
    [rows, code, locus, lane]
  )

  const longRange = EXCEEDS_RETENTION.has(range)

  return (
    <>
      <Group gap="xs" mb="xs">
        <Select
          size="xs"
          w={170}
          data={codeOptions}
          value={code}
          onChange={(v) => setCode(v ?? 'all')}
          allowDeselect={false}
          aria-label="Filter errors by type"
        />
        <Select
          size="xs"
          w={150}
          value={locus}
          onChange={(v) => setLocus(v ?? 'all')}
          allowDeselect={false}
          aria-label="Filter errors by origin"
          data={[
            { value: 'all', label: 'Local + remote' },
            { value: 'local', label: 'Local' },
            { value: 'remote', label: 'Remote' }
          ]}
        />
        {showLane && (
          <Select
            size="xs"
            w={230}
            data={laneOptions}
            value={lane}
            onChange={(v) => setLane(v ?? 'all')}
            allowDeselect={false}
            aria-label="Filter errors by protocol lane"
          />
        )}
      </Group>

      {rows.length === 0 ? (
        <Text c="dimmed" fz="sm">
          {longRange ? 'No errors in the last 30 days.' : 'No errors in this period.'}
        </Text>
      ) : filtered.length === 0 ? (
        <Text c="dimmed" fz="sm">
          No errors match the current filters.
        </Text>
      ) : (
        <table className="data-table">
          <thead>
            <tr>
              <th>Time</th>
              {showUser && <th>User</th>}
              <th>Tool</th>
              <th>Origin</th>
              {showLane && <th>Lane</th>}
              <th>Type</th>
              <th>Detail</th>
            </tr>
          </thead>
          <tbody>
            {filtered.map((r, i) => (
              <tr key={`${r.ts}|${r.tool}|${i}`}>
                <td style={{ whiteSpace: 'nowrap' }}>
                  <Text fz="xs" c="dimmed">
                    {fmtTime(r.ts)}
                  </Text>
                </td>
                {showUser && (
                  <td>
                    <UserCell userId={r.userId} email={r.userEmail} />
                  </td>
                )}
                <td>
                  <code style={{ fontSize: 11 }}>{r.tool}</code>
                  {r.upstreamId === '' && (
                    <Text component="span" fz="xs" c="dimmed" ml={6}>
                      built-in
                    </Text>
                  )}
                </td>
                <td>
                  <Badge size="xs" variant="light" color={locusOf(r) === 'local' ? 'blue' : 'grape'}>
                    {locusOf(r)}
                  </Badge>
                </td>
                {showLane && (
                  <td style={{ whiteSpace: 'nowrap' }}>
                    <Badge
                      size="xs"
                      variant="light"
                      color={laneColor(r.lane)}
                      title={r.clientName ?? undefined}
                    >
                      {r.lane ?? 'unknown'}
                    </Badge>
                  </td>
                )}
                <td>
                  <Badge size="xs" variant="light" color={(CODE_COLOR as Record<string, string>)[r.code] ?? 'gray'}>
                    {codeLabel(r.code)}
                  </Badge>
                </td>
                <td style={{ minWidth: 240 }}>
                  {r.message ? (
                    <Text
                      fz={11}
                      style={{
                        fontFamily: 'var(--mantine-font-family-monospace)',
                        wordBreak: 'break-word'
                      }}
                    >
                      {r.message}
                    </Text>
                  ) : (
                    <Text fz="xs" c="dimmed">
                      —
                    </Text>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {longRange && rows.length > 0 && (
        <Text fz="xs" c="dimmed" mt="xs">
          Error detail is retained for 30 days — earlier failures still count in the totals above
          but aren't listed here.
        </Text>
      )}
    </>
  )
}
