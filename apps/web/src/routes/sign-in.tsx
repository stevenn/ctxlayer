import { useEffect, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Alert, Button, Group, Stack, Text, TextInput, Title } from '@mantine/core'
import { fetchConfig } from '../lib/api'
import type { KnownIdp } from '@ctxlayer/shared'
import { readReturnTo } from '../lib/return-to'
import { useLoad } from '../lib/use-load'
import { BrandMark } from '../components/brand-mark'
import { Mascot } from '../components/mascot'

const PROVIDER_LABEL: Record<KnownIdp, string> = {
  google: 'Sign in with Google',
  github: 'Sign in with GitHub'
}

// Red error reasons. `pending_approval` is handled separately as a friendly,
// non-error state.
const ERROR_MESSAGE: Record<string, string> = {
  google_disabled: 'Google sign-in is not configured for this deployment.',
  github_disabled: 'GitHub sign-in is not configured for this deployment.',
  wrong_domain: 'Your Google account is outside the allowed domain for this org.',
  not_in_org: 'Your GitHub account is not a member of the allowed organisation.',
  state_mismatch: 'Your sign-in session expired. Please try again.',
  token_exchange_failed: 'Could not complete sign-in with the identity provider. Try again.',
  profile_fetch_failed: 'Could not read your profile from the identity provider.',
  idp_error: 'The identity provider returned an error during sign-in.',
  invite_required:
    'This workspace is invite-only. Enter a join code below, or ask an admin to invite you.',
  invalid_join_code: "That join code isn't valid. Double-check it and try again.",
  code_expired: 'That join code has expired. Ask an admin for a new one.',
  access_denied: "Your account isn't allowed to access this workspace.",
  suspended: 'Your access has been suspended. Contact an admin to restore it.',
  email_other_idp:
    'This email is already registered under a different sign-in provider. Use your original provider, or ask an admin to migrate the account.'
}

// Reasons that mean "you need a join code" — show the code field when one
// of these comes back so the user can retry inline.
const CODE_REASONS = new Set(['invite_required', 'invalid_join_code', 'code_expired'])

export function SignIn() {
  const [params] = useSearchParams()
  const { data: config, error: configError } = useLoad(
    async (signal) => {
      try {
        return await fetchConfig(signal)
      } catch (err) {
        if (!signal?.aborted) console.error(err)
        throw err
      }
    },
    [],
    { explain: () => 'Could not load sign-in options.' }
  )
  const idps = config?.idps ?? null
  const policy = config?.accessPolicy ?? 'open_domain'
  const accessSso = config?.accessSso ?? false

  // The SPA belongs on the canonical browser host (publicBaseUrl). If it's
  // loaded on a different host — e.g. the public MCP host (mcp.<tenant>), which
  // serves machine endpoints but not the human app — bounce to the canonical
  // host. Without this, visiting the MCP host in a browser shows a dead sign-in
  // shell (no IdPs in Access mode). Skipped in local dev, where the vite origin
  // differs from the worker's PUBLIC_BASE_URL by design.
  const offHostRedirect = useMemo(() => {
    const base = config?.publicBaseUrl
    if (!base) return null
    let canonical: URL
    try {
      canonical = new URL(base)
    } catch {
      return null
    }
    const isLocal = (h: string) =>
      h === 'localhost' || h.startsWith('localhost:') || h.startsWith('127.0.0.1')
    const here = window.location
    if (isLocal(here.host) || isLocal(canonical.host) || here.host === canonical.host) return null
    return canonical.origin + here.pathname + here.search + here.hash
  }, [config])

  useEffect(() => {
    if (offHostRedirect) window.location.replace(offHostRedirect)
  }, [offHostRedirect])

  const returnTo = readReturnTo(params)
  const [code, setCode] = useState(params.get('join') ?? '')

  const urlErrorCode = params.get('error')
  const pending = urlErrorCode === 'pending_approval'
  const urlError =
    urlErrorCode && !pending ? (ERROR_MESSAGE[urlErrorCode] ?? 'Sign-in failed.') : null

  // Show the join-code input under the invite policy, when a deep-link code
  // is present, or when an error tells us a code is needed.
  const showCode = useMemo(
    () =>
      policy === 'invite' ||
      !!params.get('join') ||
      (urlErrorCode != null && CODE_REASONS.has(urlErrorCode)),
    [policy, params, urlErrorCode]
  )

  // On a non-canonical host the effect above is navigating away — render a
  // minimal placeholder instead of the (dead) sign-in card so it never flashes.
  if (offHostRedirect) {
    return (
      <div className="auth-shell">
        <div className="auth-card">
          <Text c="dimmed">Redirecting…</Text>
        </div>
      </div>
    )
  }

  return (
    <div className="auth-shell">
      <div className="auth-card mascot-perch">
        <Mascot size={32} mood="waiting" className="mascot-perched" />
        <Stack gap="lg">
          <div>
            <Group gap={8} mb={4} align="center">
              <BrandMark size={26} />
              <Title order={2}>
                ctxlayer
              </Title>
            </Group>
            <Text c="dimmed" fz="sm">
              The agent context layer for your org.
            </Text>
          </div>

          {pending && (
            <Alert color="blue" variant="light" radius="sm" title="Access pending approval">
              Thanks for signing in — an admin needs to approve your access. You'll be able to sign
              in once they do.
            </Alert>
          )}
          {urlError && (
            <Alert color="red" variant="light" radius="sm">
              {urlError}
            </Alert>
          )}

          {showCode && (
            <TextInput
              label="Join code"
              placeholder="XXXX-XXXX-XXXX-XXXX"
              value={code}
              onChange={(e) => setCode(e.currentTarget.value)}
              autoComplete="off"
            />
          )}

          <Stack gap="xs">
            {idps === null && !configError && <Text c="dimmed">Loading…</Text>}
            {/* Access-fronted deploys sign in at the edge: a full-page nav
                into /app rides the Cloudflare Access session (or triggers the
                org login), and /api/me re-establishes the app session from
                the edge-asserted identity. On Access-only deploys this is the
                only way back in after sign-out. */}
            {accessSso && (
              <Button
                fullWidth
                variant="filled"
                onClick={() => location.assign(returnTo ?? '/app')}
              >
                Continue with your organization sign-in
              </Button>
            )}
            {idps?.map((idp) => (
              <ProviderButton key={idp} idp={idp} code={showCode ? code : ''} returnTo={returnTo} />
            ))}
            {idps?.length === 0 && !accessSso && (
              <Text c="dimmed" fz="sm">
                No identity providers are configured for this deployment. Ask an admin to set up
                Google or GitHub sign-in.
              </Text>
            )}
            {configError && (
              <Text c="red" fz="sm">
                {configError}
              </Text>
            )}
          </Stack>

          <Text c="dimmed" fz="xs">
            {policy === 'invite'
              ? 'This workspace is invite-only. You need an invite or a join code to sign in.'
              : policy === 'request'
                ? 'Sign in to request access — an admin will review and approve you.'
                : 'Only members of the configured org can sign in.'}
          </Text>
        </Stack>
      </div>
    </div>
  )
}

function ProviderButton({
  idp,
  code,
  returnTo
}: {
  idp: KnownIdp
  code: string
  returnTo: string | null
}) {
  const query = new URLSearchParams()
  if (code.trim()) query.set('join', code.trim())
  if (returnTo) query.set('return_to', returnTo)
  const href = `/idp/${idp}/start${query.size > 0 ? `?${query}` : ''}`
  return (
    <Button
      fullWidth
      variant={idp === 'google' ? 'filled' : 'default'}
      onClick={() => location.assign(href)}
    >
      {PROVIDER_LABEL[idp]}
    </Button>
  )
}
