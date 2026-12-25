import { useState } from 'react'
import { Alert, Button, Group, Stack, Text } from '@mantine/core'
import { sameAuthorizationServer } from '@ctxlayer/shared'
import type { AdminUpstreamRow, ProbeUpstreamResponse } from '@ctxlayer/shared'
import { adminProbeUpstream } from '../../../lib/api'
import { useBusyAction } from '../../../lib/use-busy'
import { explain } from './helpers'

/**
 * Where this upstream sends users to sign in (auto-registered OAuth only).
 * ctxlayer remembers the sign-in service it was set up with and refuses a
 * different one until an admin approves it here — an upstream cannot quietly
 * redirect everyone's sign-in somewhere else.
 */
export function AuthorizationServerRow({
  row,
  busy,
  onApprove
}: {
  row: AdminUpstreamRow
  busy: boolean
  onApprove: (authorizationServer: string) => void
}) {
  const approved = row.authConfig.oauth?.authorizationServer ?? null
  const [result, setResult] = useState<ProbeUpstreamResponse | null>(null)
  const { busy: checking, error, run } = useBusyAction({ explain })
  const check = () => run(async () => setResult(await adminProbeUpstream(row.url)), 'Check')

  const now = result?.oauth?.authorizationServer ?? null
  const changed = now !== null && (approved === null || !sameAuthorizationServer(approved, now))

  return (
    <Stack
      gap={6}
      p="sm"
      style={{ border: '1px solid var(--mantine-color-default-border)', borderRadius: 8 }}
    >
      <Group justify="space-between" wrap="nowrap" align="flex-start">
        <Stack gap={2}>
          <Text fz="xs" fw={600}>
            Sign-in service
          </Text>
          <Text fz="sm" style={{ overflowWrap: 'anywhere' }}>
            {approved ?? 'Not recorded yet — it is recorded when the first user connects.'}
          </Text>
        </Stack>
        <Button size="compact-sm" variant="default" onClick={check} loading={checking}>
          Check again
        </Button>
      </Group>
      {error && (
        <Text fz="xs" c="red">
          {error}
        </Text>
      )}
      {result && !changed && (
        <Text fz="xs" c="dimmed">
          {now
            ? 'Unchanged — the server still names this sign-in service.'
            : 'The server did not name a sign-in service just now.'}
        </Text>
      )}
      {changed && now && (
        <Alert color="yellow" p="xs">
          <Stack gap={6}>
            <Text fz="sm" style={{ overflowWrap: 'anywhere' }}>
              {approved
                ? `The server now names a different sign-in service: ${now}. Users cannot connect until you approve it, and everyone will have to connect again afterwards. Approve only if you expected this change.`
                : `The server names this sign-in service: ${now}.`}
            </Text>
            <Group>
              <Button size="compact-sm" onClick={() => onApprove(now)} loading={busy}>
                {approved ? 'Approve the new sign-in service' : 'Record it'}
              </Button>
            </Group>
          </Stack>
        </Alert>
      )}
    </Stack>
  )
}
