import { useEffect, useState } from 'react'
import {
  Badge,
  Button,
  Divider,
  Group,
  PasswordInput,
  Stack,
  Text,
  Textarea,
  TextInput
} from '@mantine/core'
import type { AdminGitConnectionRow, GitOAuthConfigRequest, GitProvider } from '@ctxlayer/shared'
import { CopyableValue } from '../../../components/copyable-value'
import { Section } from '../git-sources/helpers'

const OAUTH_HINTS: Record<GitProvider, string> = {
  github:
    'GitHub: register an OAuth App (or GitHub App). The addresses below are the standard ones, so only the client ID and secret are needed.',
  gitlab:
    'GitLab: register an Application with the "api" scope. The addresses below are the standard ones for the host.',
  azure:
    'Azure DevOps: register a Microsoft Entra app. Enter its authorize and token addresses, and the scopes 499b84ac-1321-427f-aa17-267ca6975798/.default and offline_access.'
}

/**
 * Standard OAuth endpoints per provider so the admin only pastes client
 * id/secret. github.com / gitlab.com (+ self-hosted via baseUrl) have fixed
 * URLs; Azure/Entra is tenant-specific so we can't default it.
 */
function defaultOAuthEndpoints(
  provider: GitProvider,
  baseUrl: string | null
): { authorizeUrl: string; tokenUrl: string; scopes: string[] } {
  if (provider === 'github') {
    const base = baseUrl ?? 'https://github.com'
    return {
      authorizeUrl: `${base}/login/oauth/authorize`,
      tokenUrl: `${base}/login/oauth/access_token`,
      scopes: ['repo']
    }
  }
  if (provider === 'gitlab') {
    const base = baseUrl ?? 'https://gitlab.com'
    return { authorizeUrl: `${base}/oauth/authorize`, tokenUrl: `${base}/oauth/token`, scopes: ['api'] }
  }
  return { authorizeUrl: '', tokenUrl: '', scopes: [] } // Entra: tenant-specific
}

export function OAuthSection({
  row,
  busy,
  onSave,
  onClear,
  onDisconnect
}: {
  row: AdminGitConnectionRow
  busy: boolean
  onSave: (cfg: GitOAuthConfigRequest) => void
  onClear: () => void
  onDisconnect: () => void
}) {
  const defaults = defaultOAuthEndpoints(row.provider, row.baseUrl)
  const [clientId, setClientId] = useState(row.oauth?.clientId ?? '')
  const [authorizeUrl, setAuthorizeUrl] = useState(row.oauth?.authorizeUrl ?? defaults.authorizeUrl)
  const [tokenUrl, setTokenUrl] = useState(row.oauth?.tokenUrl ?? defaults.tokenUrl)
  // One scope per line (Textarea) — matches the upstreams OAuth editor; the
  // save splits on any whitespace, so newline- and space-separated both work.
  const [scopes, setScopes] = useState((row.oauth?.scopes ?? defaults.scopes).join('\n'))
  const [clientSecret, setClientSecret] = useState('')

  // Re-sync form state from the server row only when the OAuth config
  // itself changes (own save / Clear OAuth round-trips — incl. clearing
  // the write-only secret field). Depending on `row` identity would wipe
  // in-progress edits whenever a SIBLING section saves, because the
  // page's reload() produces a fresh row object every time.
  useEffect(() => {
    const d = defaultOAuthEndpoints(row.provider, row.baseUrl)
    setClientId(row.oauth?.clientId ?? '')
    setAuthorizeUrl(row.oauth?.authorizeUrl ?? d.authorizeUrl)
    setTokenUrl(row.oauth?.tokenUrl ?? d.tokenUrl)
    setScopes((row.oauth?.scopes ?? d.scopes).join('\n'))
    setClientSecret('')
  }, [
    row.id,
    row.provider,
    row.baseUrl,
    row.oauth?.clientId,
    row.oauth?.authorizeUrl,
    row.oauth?.tokenUrl,
    (row.oauth?.scopes ?? []).join(' '),
    row.clientSecretConfigured
  ])

  const canSave =
    !!clientId.trim() &&
    /^https:\/\//.test(authorizeUrl.trim()) &&
    /^https:\/\//.test(tokenUrl.trim())

  // Admin connects THEMSELVES via the static OAuth dance. The start route is
  // keyed by a repo (visibility is checked per repo), so any repo of the
  // connection will do; return_to=connection comes back to this page.
  // Full-page nav — OAuth needs real browser redirects, not fetch.
  const viaRepo = row.repos[0]?.id
  const startOauth = () => {
    if (!viaRepo) return
    window.location.assign(
      `/api/git-sources/${encodeURIComponent(viaRepo)}/oauth/start?return_to=connection`
    )
  }

  return (
    <Section title="Sign-in at the provider (instead of pasting a token)">
      <Stack gap="xs">
        {row.oauth && (
          <>
            <Group gap="xs" justify="space-between" wrap="nowrap">
              <Group gap="xs">
                <Text fz="xs" c="dimmed">
                  Your connection
                </Text>
                <Badge
                  color={row.currentUserConnected ? 'green' : 'gray'}
                  variant={row.currentUserConnected ? 'filled' : 'light'}
                >
                  {row.currentUserConnected ? 'connected' : 'not connected'}
                </Badge>
              </Group>
              <Group gap="xs">
                {row.currentUserConnected && (
                  <Button
                    size="xs"
                    variant="subtle"
                    color="red"
                    onClick={onDisconnect}
                    disabled={busy}
                  >
                    Disconnect
                  </Button>
                )}
                <Button size="xs" onClick={startOauth} disabled={busy || !viaRepo}>
                  {row.currentUserConnected ? 'Reconnect' : 'Connect'}
                </Button>
              </Group>
            </Group>
            <Text fz="xs" c="dimmed">
              Reconnect renews your sign-in with the same permissions. To sign in with different
              scopes, Disconnect first and then Connect.
            </Text>
            <Divider my={4} />
          </>
        )}
        <Text fz="xs" c="dimmed">
          Register an app at the provider and enter its details here; people can then connect by
          signing in. The secret is stored encrypted. {OAUTH_HINTS[row.provider]}
        </Text>
        <CopyableValue
          label="Redirect URL — allow this one in the app you register"
          value={row.oauthRedirectUri}
        />
        <TextInput
          size="xs"
          label="Client ID"
          value={clientId}
          onChange={(e) => setClientId(e.currentTarget.value)}
        />
        <PasswordInput
          size="xs"
          label="Client secret"
          placeholder={
            row.clientSecretConfigured ? '•••••• set — blank keeps it' : 'paste the OAuth app secret'
          }
          value={clientSecret}
          onChange={(e) => setClientSecret(e.currentTarget.value)}
        />
        <TextInput
          size="xs"
          label="Authorize address"
          placeholder="https://…/oauth/authorize"
          value={authorizeUrl}
          onChange={(e) => setAuthorizeUrl(e.currentTarget.value)}
        />
        <TextInput
          size="xs"
          label="Token address"
          placeholder="https://…/oauth/token"
          value={tokenUrl}
          onChange={(e) => setTokenUrl(e.currentTarget.value)}
        />
        <Textarea
          size="xs"
          label="Scopes"
          description="One per line (or space-separated)."
          placeholder="api"
          autosize
          minRows={2}
          maxRows={8}
          value={scopes}
          onChange={(e) => setScopes(e.currentTarget.value)}
        />
        <Group justify="flex-end" gap="xs">
          {row.oauth && (
            <Button size="xs" variant="subtle" color="red" onClick={onClear} disabled={busy}>
              Remove app
            </Button>
          )}
          <Button
            size="xs"
            onClick={() =>
              onSave({
                clientId: clientId.trim(),
                authorizeUrl: authorizeUrl.trim(),
                tokenUrl: tokenUrl.trim(),
                scopes: scopes.split(/\s+/).filter(Boolean),
                ...(clientSecret.trim() ? { clientSecret: clientSecret.trim() } : {})
              })
            }
            loading={busy}
            disabled={!canSave}
          >
            {row.oauth ? 'Update app' : 'Save app'}
          </Button>
        </Group>
      </Stack>
    </Section>
  )
}
