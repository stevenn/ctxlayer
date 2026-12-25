import { useState } from 'react'
import { Button, Group, PasswordInput, Stack, Text } from '@mantine/core'
import type { AdminGitConnectionRow } from '@ctxlayer/shared'
import { Section } from '../git-sources/helpers'

/** The shared token, shown when reading or writing uses one. */
export function SharedTokenSection({
  row,
  busy,
  onSetToken,
  onClearToken
}: {
  row: AdminGitConnectionRow
  busy: boolean
  onSetToken: (token: string) => void
  onClearToken: () => void
}) {
  const [token, setToken] = useState('')
  return (
    <Section title="Shared token">
      <Stack gap="xs">
        <Text fz="xs" c="dimmed">
          A personal access token from the provider that can read the repository (and write, if
          changes are sent back with it). Stored encrypted.
          {row.sharedCredentialConfigured ? ' A token is set — paste a new one to replace it.' : ''}
        </Text>
        <PasswordInput
          size="xs"
          aria-label="Shared token (personal access token)"
          placeholder={
            row.sharedCredentialConfigured
              ? 'Paste a new token to replace the stored one…'
              : 'Paste a personal access token…'
          }
          value={token}
          onChange={(e) => setToken(e.currentTarget.value)}
          disabled={busy}
        />
        <Group justify="flex-end" gap="xs">
          {row.sharedCredentialConfigured && (
            <Button size="xs" variant="subtle" color="red" onClick={onClearToken} disabled={busy}>
              Clear token
            </Button>
          )}
          <Button
            size="xs"
            variant="default"
            onClick={() => {
              if (!token.trim()) return
              onSetToken(token.trim())
              setToken('')
            }}
            disabled={!token.trim() || busy}
          >
            {row.sharedCredentialConfigured ? 'Replace token' : 'Set token'}
          </Button>
        </Group>
      </Stack>
    </Section>
  )
}
