import { useState } from 'react'
import { Select, Text, TextInput } from '@mantine/core'
import type { GitCredStrategy, GitProvider } from '@ctxlayer/shared'
import { FormModalShell } from '../../../components/form-modal-shell'
import { adminCreateGitConnection } from '../../../lib/api'
import { useBusyAction } from '../../../lib/use-busy'
import { PROVIDER_LABELS, STRATEGY_OPTIONS, explain } from '../git-sources/helpers'

const PROVIDERS = (Object.keys(PROVIDER_LABELS) as GitProvider[]).map((value) => ({
  value,
  label: PROVIDER_LABELS[value]
}))

/** What the host field is for, per provider. Blank means the public service. */
const HOST_HINT: Record<GitProvider, { placeholder: string; description: string }> = {
  github: {
    placeholder: 'https://github.example.com',
    description: 'Only for GitHub Enterprise Server. Leave empty for github.com.'
  },
  gitlab: {
    placeholder: 'https://gitlab.example.com',
    description: 'Only for a self-hosted GitLab. Leave empty for gitlab.com.'
  },
  azure: {
    placeholder: 'https://acme.visualstudio.com',
    description: 'Only for an older visualstudio.com address or a server. Leave empty for dev.azure.com.'
  }
}

/**
 * Make a connection before any repository: pick where to sign in and how,
 * then set the token or sign-in app on its page and pick repositories from a
 * list. Conditionally mounted by the caller, so state resets on close.
 */
export function CreateConnectionModal({
  onClose,
  onCreated
}: {
  onClose: () => void
  onCreated: (id: string) => void
}) {
  const [displayName, setDisplayName] = useState('')
  const [provider, setProvider] = useState<GitProvider>('github')
  const [baseUrl, setBaseUrl] = useState('')
  const [readStrategy, setReadStrategy] = useState<GitCredStrategy>('shared_bearer')
  const [writeStrategy, setWriteStrategy] = useState<GitCredStrategy>('user_bearer')
  const { busy, error, run: withBusy } = useBusyAction({ explain })

  const host = baseUrl.trim()
  const hostInvalid = host !== '' && !/^https:\/\/[^\s/]+/.test(host)
  const canSubmit = displayName.trim() !== '' && !hostInvalid

  async function submit() {
    if (!canSubmit) return
    await withBusy(async () => {
      const created = await adminCreateGitConnection({
        displayName: displayName.trim(),
        provider,
        baseUrl: host || undefined,
        readStrategy,
        writeStrategy
      })
      onCreated(created.id)
    }, 'Create')
  }

  return (
    <FormModalShell
      title="New connection"
      size="lg"
      error={error}
      busy={busy}
      submitLabel="Create"
      submitDisabled={!canSubmit}
      onSubmit={submit}
      onClose={onClose}
    >
      <TextInput
        label="Name"
        placeholder="Acme on GitHub"
        description="The account or organization this signs in to."
        value={displayName}
        onChange={(e) => setDisplayName(e.currentTarget.value)}
        data-autofocus
      />
      <Select
        label="Provider"
        data={PROVIDERS}
        value={provider}
        onChange={(v) => v && setProvider(v as GitProvider)}
        allowDeselect={false}
      />
      <TextInput
        label="Host (optional)"
        placeholder={HOST_HINT[provider].placeholder}
        description={HOST_HINT[provider].description}
        value={baseUrl}
        onChange={(e) => setBaseUrl(e.currentTarget.value)}
        error={hostInvalid ? 'Must be an https:// address' : undefined}
      />
      <Select
        label="Reading the repositories"
        description="A shared token keeps scheduled checks running by themselves, and lets you pick repositories from a list straight away."
        data={STRATEGY_OPTIONS}
        value={readStrategy}
        onChange={(v) => v && setReadStrategy(v as GitCredStrategy)}
        allowDeselect={false}
      />
      <Select
        label="Sending changes back"
        description="Personal credentials make the editor the author of a pull request."
        data={STRATEGY_OPTIONS}
        value={writeStrategy}
        onChange={(v) => v && setWriteStrategy(v as GitCredStrategy)}
        allowDeselect={false}
      />
      <Text fz="xs" c="dimmed">
        Nothing is contacted yet. You land on the connection’s page, which says what is left to set
        up. The provider and host cannot be changed afterwards.
      </Text>
    </FormModalShell>
  )
}
