import { useState } from 'react'
import { Button, Group, Select, Switch, TextInput } from '@mantine/core'
import type { ProbeUpstreamResponse, SupportedTransport } from '@ctxlayer/shared'
import { FormModalShell } from '../../../components/form-modal-shell'
import { adminCreateUpstream, adminProbeUpstream } from '../../../lib/api'
import { useBusyAction } from '../../../lib/use-busy'
import { useSlugSuggest } from '../../../lib/use-slug-suggest'
import {
  AUTH_OPTIONS,
  OAUTH_STATIC,
  TRANSPORT_OPTIONS,
  explain,
  persistedStrategy,
  type FormAuthStrategy
} from './helpers'
import {
  EMPTY_OAUTH_FIELDS,
  OAuthClientFields,
  buildStaticOAuth,
  type OAuthClientFieldValues
} from './OAuthClientFields'
import { ProbeResult } from './ProbeResult'
import { recommendedFormStrategy } from './probe-summary'

// Conditionally mounted by the caller (`{createOpen && …}`), so all state
// resets for free on close — no `opened` prop / reset effect.
export function CreateUpstreamModal({
  onClose,
  onCreated
}: {
  onClose: () => void
  onCreated: (id: string) => void
}) {
  const [displayName, setDisplayName] = useState('')
  const slugField = useSlugSuggest('upstream', displayName)
  const [transport, setTransport] = useState<SupportedTransport>('streamable_http')
  const [url, setUrl] = useState('')
  const [authStrategy, setAuthStrategy] = useState<FormAuthStrategy>('user_bearer')
  const [oauthFields, setOauthFields] = useState<OAuthClientFieldValues>(EMPTY_OAUTH_FIELDS)
  const [isPrivate, setIsPrivate] = useState(false)
  const { busy, error, run: withBusy } = useBusyAction({ explain })
  // The last check, with the URL it was run for: a result stops applying the
  // moment the URL is edited.
  const [probe, setProbe] = useState<{ url: string; result: ProbeUpstreamResponse } | null>(null)
  const checked = probe && probe.url === url.trim() ? probe.result : null

  // Check the URL and fill in what the server itself says about transport
  // and sign-in. Everything stays editable afterwards.
  const check = () =>
    withBusy(async () => {
      const target = url.trim()
      const result = await adminProbeUpstream(target)
      setProbe({ url: target, result })
      const strategy = recommendedFormStrategy(result)
      if (!result.recommended || !strategy) return
      setTransport(result.recommended.transport)
      setAuthStrategy(strategy)
      if (result.serverName && !displayName.trim()) setDisplayName(result.serverName)
      if (strategy === OAUTH_STATIC && result.oauth) {
        const found = result.oauth
        setOauthFields((v) => ({
          ...v,
          authorizeUrl: found.authorizeUrl ?? v.authorizeUrl,
          tokenUrl: found.tokenUrl ?? v.tokenUrl,
          scope: found.scopes.length ? found.scopes.join('\n') : v.scope
        }))
      }
    }, 'Check')

  const submit = () =>
    withBusy(async () => {
      const oauth =
        authStrategy === OAUTH_STATIC
          ? buildStaticOAuth(oauthFields)
          : authStrategy === 'user_oauth' && checked?.oauth
            ? // Record the sign-in service the check found as the approved one.
              { authorizationServer: checked.oauth.authorizationServer }
            : undefined
      const created = await adminCreateUpstream({
        slug: slugField.slug.trim(),
        displayName: displayName.trim(),
        transport,
        url: url.trim(),
        authStrategy: persistedStrategy(authStrategy),
        authConfig: oauth ? { oauth } : undefined,
        enabled: true,
        private: isPrivate
      })
      onCreated(created.id)
    }, 'Create')

  return (
    <FormModalShell
      title="New upstream"
      size="lg"
      error={error}
      busy={busy}
      submitLabel="Create"
      submitDisabled={!slugField.slug.trim() || !displayName.trim() || !url.trim()}
      onSubmit={submit}
      onClose={onClose}
    >
      <Group align="flex-end" gap="xs" wrap="nowrap">
        <TextInput
          label="Upstream MCP URL"
          placeholder="https://mcp.notion.com/mcp"
          description="Paste the address and press Check — ctxlayer works out the transport and sign-in for you."
          style={{ flex: 1 }}
          value={url}
          onChange={(e) => setUrl(e.currentTarget.value)}
        />
        <Button variant="default" onClick={check} loading={busy} disabled={!url.trim()}>
          Check
        </Button>
      </Group>
      {checked && <ProbeResult result={checked} />}
      <TextInput
        label="Display name"
        placeholder="Notion"
        value={displayName}
        onChange={(e) => setDisplayName(e.currentTarget.value)}
      />
      <TextInput
        label="Slug"
        placeholder="up-notion"
        description="Used in tool namespacing — agents see up-notion__search_pages. Must start with up-, then lowercase/digits/dashes, max 24. Immutable after creation."
        value={slugField.slug}
        onChange={(e) => slugField.setSlug(e.currentTarget.value)}
      />
      <Select
        label="Transport"
        data={TRANSPORT_OPTIONS}
        value={transport}
        onChange={(v) => v && setTransport(v as SupportedTransport)}
        allowDeselect={false}
      />
      <Select
        label="Auth strategy"
        data={AUTH_OPTIONS.map((o) => ({
          value: o.value,
          label: o.label
        }))}
        value={authStrategy}
        onChange={(v) => v && setAuthStrategy(v as FormAuthStrategy)}
        allowDeselect={false}
        description={AUTH_OPTIONS.find((o) => o.value === authStrategy)?.description}
      />
      {authStrategy === OAUTH_STATIC && (
        <OAuthClientFields
          values={oauthFields}
          onChange={(patch) => setOauthFields((v) => ({ ...v, ...patch }))}
        />
      )}
      <Switch
        label="Private — only visible to me"
        description="Nobody else sees it: not in their agents, not on their My connections page, not on other admins' pages. You can share it with the org later; that can't be undone."
        checked={isPrivate}
        onChange={(e) => setIsPrivate(e.currentTarget.checked)}
      />
    </FormModalShell>
  )
}
