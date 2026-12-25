import { useEffect, useState } from 'react'
import { Alert, Button, Group, Stack, Switch, Text, TextInput } from '@mantine/core'
import type {
  AdminGitConnectionRow,
  GitDiscoverResponse,
  GitRepoRef,
  UpdateGitConnectionRequest
} from '@ctxlayer/shared'
import { Section } from '../git-sources/helpers'
import { SCOPE_LABELS, discoveryFailureText, repoRefKey, repoRefLabel } from './discovery-text'

/** The result of "Test connection", in one sentence. */
export function testResultText(result: GitDiscoverResponse, personal: boolean): string {
  if (!result.ok) return discoveryFailureText(result.reason, personal)
  const n = result.repos.length
  const who = result.account ? `, signed in as ${result.account}` : ''
  const count = `${result.complete ? '' : 'at least '}${n} ${n === 1 ? 'repository' : 'repositories'} within reach`
  const via = result.via === 'shared' ? 'the shared token' : 'your own connection'
  return `It works${who}: ${count}. Checked with ${via}.`
}

/**
 * Repositories the hourly check found that are not mirrored yet. They are
 * offered, never added by themselves.
 */
export function NewReposSection({
  row,
  busy,
  onAdd,
  onDismiss
}: {
  row: AdminGitConnectionRow
  busy: boolean
  onAdd: (repos: GitRepoRef[]) => void
  onDismiss: (repos: GitRepoRef[]) => void
}) {
  const found = row.discovery.newRepos
  if (found.length === 0) return null
  return (
    <Alert
      color="blue"
      variant="light"
      radius="sm"
      title={`${found.length} new ${found.length === 1 ? 'repository' : 'repositories'} found`}
    >
      <Stack gap={6}>
        {found.map((r) => (
          <Group key={repoRefKey(r)} justify="space-between" wrap="nowrap" gap="xs">
            <Text fz="sm">
              {repoRefLabel(r)}{' '}
              <Text span fz="xs" c="dimmed">
                seen {new Date(r.firstSeenAt * 1000).toLocaleDateString()}
              </Text>
            </Text>
            <Group gap={6} wrap="nowrap">
              <Button size="compact-xs" disabled={busy} onClick={() => onAdd([r])}>
                Add
              </Button>
              <Button size="compact-xs" variant="default" disabled={busy} onClick={() => onDismiss([r])}>
                Dismiss
              </Button>
            </Group>
          </Group>
        ))}
        {found.length > 1 && (
          <Group gap={6} mt={4}>
            <Button size="compact-xs" variant="light" disabled={busy} onClick={() => onAdd(found.slice(0, 50))}>
              Add all
            </Button>
            <Button size="compact-xs" variant="default" disabled={busy} onClick={() => onDismiss(found)}>
              Dismiss all
            </Button>
          </Group>
        )}
      </Stack>
    </Alert>
  )
}

/** Which account discovery is limited to, and whether to look every hour. */
export function DiscoverySection({
  row,
  busy,
  onSave
}: {
  row: AdminGitConnectionRow
  busy: boolean
  onSave: (patch: UpdateGitConnectionRequest) => void
}) {
  const d = row.discovery
  const [scope, setScope] = useState(d.orgScope)
  const [enabled, setEnabled] = useState(d.enabled)
  useEffect(() => {
    setScope(d.orgScope)
    setEnabled(d.enabled)
  }, [d.orgScope, d.enabled])

  const shared = row.readStrategy === 'shared_bearer'
  const canWatch = shared && scope.trim() !== ''
  const dirty = scope.trim() !== d.orgScope || (enabled && canWatch) !== d.enabled
  const labels = SCOPE_LABELS[row.provider]

  return (
    <Section title="Discovery">
      <Stack gap="sm">
        <TextInput
          label={labels.label}
          placeholder={labels.placeholder}
          description="Limits the repository list, and the hourly check, to this one account. Leave empty to list everything the credential can reach."
          value={scope}
          onChange={(e) => setScope(e.currentTarget.value)}
        />
        <Switch
          label="Look for new repositories every hour"
          description={
            !shared
              ? 'Needs a shared token: the check runs unattended and never borrows a person’s credential.'
              : scope.trim() === ''
                ? 'Fill in the account above first, so the check stays inside it.'
                : 'New repositories are listed here for you to add or dismiss. Nothing is mirrored by itself.'
          }
          checked={enabled && canWatch}
          disabled={!canWatch}
          onChange={(e) => setEnabled(e.currentTarget.checked)}
        />
        {d.enabled && (
          <Text fz="xs" c={d.lastError ? 'red' : 'dimmed'}>
            {d.lastError
              ? `The last check failed: ${discoveryFailureText(d.lastError, false)}`
              : d.lastRunAt
                ? `Last checked ${new Date(d.lastRunAt * 1000).toLocaleString()}.`
                : 'Not checked yet; the first check takes stock of what is there now.'}
          </Text>
        )}
        <Group>
          <Button
            variant="default"
            disabled={!dirty || busy}
            onClick={() => onSave({ orgScope: scope.trim(), discoverNewRepos: enabled && canWatch })}
          >
            Save
          </Button>
        </Group>
      </Stack>
    </Section>
  )
}
