import { useState } from 'react'
import { Button, Group, PasswordInput, Stack, Text } from '@mantine/core'
import type { AdminGitSourceRow } from '@ctxlayer/shared'
import { gitSyncErrorMessage } from '../../../lib/git-sync-error'
import { Section } from './helpers'

/** How the last sync ended, and a button to run one now. */
export function SyncStatusSection({
  row,
  busy,
  syncing,
  onSyncNow
}: {
  row: AdminGitSourceRow
  busy: boolean
  /** A sync is running: the last result is about to be replaced. */
  syncing: boolean
  onSyncNow: () => void
}) {
  const lastSynced = row.lastSyncedAt ? new Date(row.lastSyncedAt * 1000).toLocaleString() : 'never'
  const friendlyError = row.lastSyncError ? gitSyncErrorMessage(row.lastSyncError) : ''
  return (
    <Section title="Last sync">
      <Group justify="space-between" align="flex-start" wrap="nowrap">
        <div>
          <Text fz="sm">
            {syncing
              ? 'Syncing…'
              : `${lastSynced}${row.lastSyncStatus ? ` · ${row.lastSyncStatus}` : ''}`}
          </Text>
          {!syncing && row.lastSyncError && (
            <>
              <Text fz="xs" c="red">
                {friendlyError}
              </Text>
              {friendlyError !== row.lastSyncError && (
                <Text fz="xs" c="dimmed" ff="monospace">
                  {row.lastSyncError}
                </Text>
              )}
            </>
          )}
        </div>
        <Button size="xs" onClick={onSyncNow} disabled={busy || !row.enabled} loading={syncing}>
          Sync now
        </Button>
      </Group>
    </Section>
  )
}

/** The shared token, shown when reading or writing uses one. */
export function SharedTokenSection({
  row,
  busy,
  onSetToken,
  onClearToken
}: {
  row: AdminGitSourceRow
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

/** Whose connection the scheduled check uses when reading is personal. */
export function ScheduledSyncSection({
  row,
  busy,
  onUseMyIdentity,
  onClearIdentity
}: {
  row: AdminGitSourceRow
  busy: boolean
  onUseMyIdentity: () => void
  onClearIdentity: () => void
}) {
  return (
    <Section title="Scheduled check">
      <Group justify="space-between" align="center" wrap="nowrap">
        {row.syncAsUser ? (
          <>
            <Text fz="sm">
              Runs with <strong>{row.syncAsUser.email}</strong>'s connection.
            </Text>
            <Button size="xs" variant="subtle" color="red" onClick={onClearIdentity} disabled={busy}>
              Stop scheduled sync
            </Button>
          </>
        ) : (
          <>
            <Text fz="sm" c="orange">
              Off. Reading uses personal credentials, so the scheduled check needs one person's
              connection to run with. Until then, use Sync now.
            </Text>
            <Button
              size="xs"
              variant="default"
              onClick={onUseMyIdentity}
              disabled={busy || !row.currentUserConnected}
              title={
                row.currentUserConnected
                  ? 'Scheduled checks will use your stored connection'
                  : 'Connect your own account for this repository first'
              }
            >
              Use my connection
            </Button>
          </>
        )}
      </Group>
    </Section>
  )
}
