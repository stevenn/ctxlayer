import { useEffect, useMemo, useState } from 'react'
import { Alert, Select, Stack, Switch, Text, TextInput } from '@mantine/core'
import { isStaticOAuthConfig } from '@ctxlayer/shared'
import type { AdminUpstreamRow, SupportedTransport, UpdateUpstreamRequest } from '@ctxlayer/shared'
import { SaveBar } from '../../../components/detail-page'
import {
  AUTH_OPTIONS,
  OAUTH_STATIC,
  TRANSPORT_OPTIONS,
  formStrategy,
  persistedStrategy,
  type FormAuthStrategy
} from './helpers'
import {
  OAuthClientFields,
  buildStaticOAuth,
  oauthFieldsFromConfig,
  type OAuthClientFieldValues
} from './OAuthClientFields'
import { AuthorizationServerRow } from './AuthorizationServerRow'
import { CopyableValue } from '../../../components/copyable-value'

interface SetupValues {
  displayName: string
  transport: SupportedTransport
  url: string
  authStrategy: FormAuthStrategy
  oauth: OAuthClientFieldValues
  enabled: boolean
}

function fromRow(row: AdminUpstreamRow): SetupValues {
  return {
    displayName: row.displayName,
    transport: row.transport,
    url: row.url,
    authStrategy: formStrategy(row.authStrategy, row.authConfig),
    oauth: oauthFieldsFromConfig(row.authConfig.oauth),
    enabled: row.enabled
  }
}

const originOf = (url: string): string | null => {
  try {
    return new URL(url).origin
  } catch {
    return null
  }
}

/**
 * True when saving would send stored credentials somewhere new — the server
 * then drops every user's credential for this upstream. Mirrors the worker's
 * `credentialTargetChanged` closely enough to warn before the click.
 */
export function signsEveryoneOut(row: AdminUpstreamRow, v: SetupValues): boolean {
  if (originOf(row.url) !== originOf(v.url.trim())) return true
  if (row.authStrategy !== persistedStrategy(v.authStrategy)) return true
  if (persistedStrategy(v.authStrategy) !== 'user_oauth') return false
  const before = isStaticOAuthConfig(row.authConfig) ? originOf(row.authConfig.oauth?.tokenUrl ?? '') : null
  const after = v.authStrategy === OAUTH_STATIC ? originOf(v.oauth.tokenUrl.trim()) : null
  return before !== after
}

/**
 * What this upstream is and how people sign in to it: name, address,
 * transport, sign-in type and — for a hand-registered app — its client.
 * Saves only these; the Advanced tab owns the rest of the stored config.
 */
export function SetupForm({
  row,
  busy,
  onSave
}: {
  row: AdminUpstreamRow
  busy: boolean
  onSave: (patch: UpdateUpstreamRequest) => void
}) {
  const base = useMemo(() => fromRow(row), [row])
  const baseKey = JSON.stringify(base)
  const [v, setV] = useState<SetupValues>(base)
  // Follow the server row only when one of THESE fields changes there, so a
  // save on another tab does not wipe an edit in progress here.
  // Keyed on the serialised fields (`base` is a new object on every reload).
  useEffect(() => setV(JSON.parse(baseKey)), [baseKey])
  const set = (patch: Partial<SetupValues>) => setV((cur) => ({ ...cur, ...patch }))
  const dirty = JSON.stringify(v) !== baseKey

  const isStatic = v.authStrategy === OAUTH_STATIC
  const isOauth = v.authStrategy === 'user_oauth' || isStatic

  const save = () => {
    const authConfig = { ...row.authConfig }
    // Only meaningful for per-user OAuth; a stale value would produce bogus
    // expiry warnings after the strategy moves off it.
    if (!isOauth) authConfig.grantLifetimeDays = undefined
    if (isStatic) {
      const oauth = buildStaticOAuth(v.oauth)
      if (oauth) authConfig.oauth = oauth
    } else if (isStaticOAuthConfig(authConfig)) {
      // Left pre-registered mode: drop the client so the server no longer
      // treats this as one.
      authConfig.oauth = undefined
    }
    onSave({
      displayName: v.displayName,
      transport: v.transport,
      url: v.url,
      authStrategy: persistedStrategy(v.authStrategy),
      enabled: v.enabled,
      authConfig
    })
  }

  return (
    <Stack gap="sm">
      <TextInput
        label="Name"
        value={v.displayName}
        onChange={(e) => set({ displayName: e.currentTarget.value })}
      />
      <TextInput
        label="Server address"
        description="The MCP endpoint ctxlayer calls."
        value={v.url}
        onChange={(e) => set({ url: e.currentTarget.value })}
      />
      <Select
        label="Connection type"
        data={TRANSPORT_OPTIONS}
        value={v.transport}
        onChange={(val) => val && set({ transport: val as SupportedTransport })}
        allowDeselect={false}
      />
      <Select
        label="How people sign in"
        data={AUTH_OPTIONS.map((o) => ({ value: o.value, label: o.label }))}
        value={v.authStrategy}
        onChange={(val) => val && set({ authStrategy: val as FormAuthStrategy })}
        allowDeselect={false}
        description={AUTH_OPTIONS.find((o) => o.value === v.authStrategy)?.description}
      />
      {v.authStrategy === 'user_oauth' && row.authStrategy === 'user_oauth' && (
        <AuthorizationServerRow
          row={row}
          busy={busy}
          onApprove={(authorizationServer) =>
            onSave({
              authConfig: {
                ...row.authConfig,
                oauth: { ...(row.authConfig.oauth ?? {}), authorizationServer }
              }
            })
          }
        />
      )}
      {isStatic && (
        <>
          <CopyableValue
            label="Redirect URL — allow this one in the app you register at the provider"
            value={row.oauthRedirectUri}
          />
          <OAuthClientFields
            values={v.oauth}
            onChange={(patch) => set({ oauth: { ...v.oauth, ...patch } })}
            secretConfigured={row.clientSecretConfigured}
          />
        </>
      )}
      <Switch
        label="Enabled"
        checked={v.enabled}
        onChange={(e) => set({ enabled: e.currentTarget.checked })}
        description="When off, nobody sees this server and agents get none of its tools."
      />
      <Text fz="xs" c="dimmed">
        Slug <code>{row.slug}</code> cannot change: agents refer to tools by it.
      </Text>
      {dirty && signsEveryoneOut(row, v) && (
        <Alert color="yellow" variant="light" radius="sm">
          Saving this signs every user out of this server: stored sign-ins and tokens belong to the
          old address or sign-in type and are removed. Everyone connects again afterwards.
        </Alert>
      )}
      <SaveBar dirty={dirty} busy={busy} onSave={save} onReset={() => setV(base)} />
    </Stack>
  )
}
