import { Button, Group, Text } from '@mantine/core'
import { Link } from 'react-router-dom'
import type { AdminUpstreamRow } from '@ctxlayer/shared'

export function ToolsCacheSection({
  row,
  busy,
  onRefresh
}: {
  row: AdminUpstreamRow
  busy: boolean
  onRefresh: () => void
}) {
  const cachedAt = row.toolsCachedAt ? new Date(row.toolsCachedAt * 1000).toLocaleString() : 'never'
  const needsAdminConnection =
    row.authStrategy === 'user_bearer' || row.authStrategy === 'user_oauth'

  return (
    <Group justify="space-between" align="center" gap="md">
      <div style={{ flex: '1 1 320px', minWidth: 0 }}>
        <Text fz="sm">
          {row.toolsCount} cached {row.toolsCount === 1 ? 'tool' : 'tools'} · last refreshed {cachedAt}
        </Text>
        {needsAdminConnection && (
          <Text fz="xs" c="dimmed">
            Refresh uses <strong>your own</strong> connection. If you haven't{' '}
            {row.authStrategy === 'user_oauth' ? 'completed the OAuth flow' : 'pasted a token'} for
            this upstream on <Link to="/app/upstreams">My connections</Link> yet, do that first.
          </Text>
        )}
      </div>
      <Button size="xs" variant="default" onClick={onRefresh} disabled={busy}>
        Refresh now
      </Button>
    </Group>
  )
}
