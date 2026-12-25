import { Alert, Stack, Text } from '@mantine/core'
import type { AdminUpstreamRow } from '@ctxlayer/shared'
import { KV } from '../../../components/admin-bits'
import { Section, signInLabel } from './helpers'

/** What still has to happen before people can use this upstream. */
export function nextSteps(row: AdminUpstreamRow): string[] {
  const steps: string[] = []
  if (!row.enabled) steps.push('It is switched off. Turn it on under Setup.')
  if (row.authStrategy === 'shared_bearer' && !row.sharedCredentialConfigured) {
    steps.push('Set the shared token below — without it no call can go through.')
  }
  const personal = row.authStrategy === 'user_oauth' || row.authStrategy === 'user_bearer'
  if (personal && !row.currentUserConnected && row.toolsCount === 0) {
    steps.push('Connect your own account below, so ctxlayer can read the list of tools.')
  } else if (row.toolsCount === 0) {
    steps.push('No tools loaded yet. Refresh the list on the Tools tab.')
  }
  if (!row.private && row.visibility.length === 0) {
    steps.push('Nobody can use it yet. Choose who gets it on the Access tab.')
  }
  return steps
}

export function OverviewTab({ row }: { row: AdminUpstreamRow }) {
  const steps = nextSteps(row)
  const refreshed = row.toolsCachedAt
    ? new Date(row.toolsCachedAt * 1000).toLocaleString()
    : null
  return (
    <>
      {steps.length > 0 && (
        <Alert color="yellow" variant="light" radius="sm" title="Still to do">
          <Stack gap={4}>
            {steps.map((s) => (
              <Text fz="sm" key={s}>
                {s}
              </Text>
            ))}
          </Stack>
        </Alert>
      )}
      <Section title="At a glance">
        <Stack gap={4}>
          <KV w={110} k="Server address" v={<span style={{ overflowWrap: 'anywhere' }}>{row.url}</span>} />
          <KV w={110} k="Sign-in" v={signInLabel(row.authStrategy, row.authConfig)} />
          <KV
            w={110}
            k="Who can use it"
            v={
              row.private
                ? 'Only you (private)'
                : row.visibility.length === 0
                  ? 'Nobody yet'
                  : `${row.visibility.length} access rule${row.visibility.length === 1 ? '' : 's'}`
            }
          />
          <KV
            w={110}
            k="Tools"
            v={
              row.toolsCount === 0
                ? 'None loaded yet'
                : `${row.toolsCount}${refreshed ? `, list read ${refreshed}` : ''}`
            }
          />
        </Stack>
      </Section>
    </>
  )
}
