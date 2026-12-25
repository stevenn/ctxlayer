import { Alert, Stack, Text } from '@mantine/core'
import type { ProbeUpstreamResponse } from '@ctxlayer/shared'
import { CopyableValue } from '../../../components/copyable-value'
import { describeProbe } from './probe-summary'

/** Outcome of "Check" on an upstream URL. */
export function ProbeResult({ result }: { result: ProbeUpstreamResponse }) {
  const { ok, text } = describeProbe(result)
  const needsManualApp = ok && result.oauth !== null && !result.oauth.dynamicRegistration
  return (
    <Alert color={ok ? 'green' : 'yellow'} p="xs">
      <Stack gap={6}>
        <Text fz="sm">{text}</Text>
        {needsManualApp && <CopyableValue label="Redirect URL" value={result.redirectUri} />}
      </Stack>
    </Alert>
  )
}
