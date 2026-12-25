import { Alert, Button, Code, CopyButton, Group, Stack, Text } from '@mantine/core'
import type { ProbeUpstreamResponse } from '@ctxlayer/shared'
import { describeProbe } from './probe-summary'

/** A value the admin has to paste somewhere else, with a copy button. */
export function CopyableValue({ label, value }: { label: string; value: string }) {
  return (
    <Stack gap={2}>
      <Text fz="xs" c="dimmed">
        {label}
      </Text>
      <Group gap="xs" wrap="nowrap">
        <Code style={{ overflowWrap: 'anywhere', flex: 1 }}>{value}</Code>
        <CopyButton value={value}>
          {({ copied, copy }) => (
            <Button size="compact-xs" variant="default" onClick={copy}>
              {copied ? 'Copied' : 'Copy'}
            </Button>
          )}
        </CopyButton>
      </Group>
    </Stack>
  )
}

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
