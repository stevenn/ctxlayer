import { isStaticOAuthConfig } from '@ctxlayer/shared'
import type {
  AttachedDocRef,
  AttachedSkillRef,
  AuthStrategy,
  SupportedTransport,
  UpstreamAuthConfig,
  UpstreamToolSummary
} from '@ctxlayer/shared'
import { bodyMessage, explain as explainBase } from '../../../lib/explain'

// Canonical admin micro-components live in components/admin-bits; re-exported
// here so the sibling section files keep their local import path.
export { Section, SubSection } from '../../../components/admin-bits'

export const TRANSPORT_OPTIONS: { value: SupportedTransport; label: string }[] = [
  { value: 'streamable_http', label: 'Streamable HTTP (most servers)' },
  { value: 'sse', label: 'SSE (older servers)' }
]

/**
 * A UI-only strategy. The persisted `auth_strategy` is still `user_oauth` for
 * both DCR and pre-registered clients — the wire/worker tell them apart with
 * `isStaticOAuthConfig` (no new enum value, no migration). The form splits them
 * so a modern DCR setup doesn't render the static-client form it should leave
 * blank, and a non-DCR setup gets a dedicated form of its own.
 */
export type FormAuthStrategy = AuthStrategy | 'user_oauth_static'

export const OAUTH_STATIC: FormAuthStrategy = 'user_oauth_static'

/** Collapse the synthetic option back to the persisted `user_oauth`. */
export function persistedStrategy(s: FormAuthStrategy): AuthStrategy {
  return s === 'user_oauth_static' ? 'user_oauth' : s
}

/** Pick the form option for an existing row (static iff it carries a client). */
export function formStrategy(
  authStrategy: AuthStrategy,
  authConfig: UpstreamAuthConfig
): FormAuthStrategy {
  return authStrategy === 'user_oauth' && isStaticOAuthConfig(authConfig)
    ? 'user_oauth_static'
    : authStrategy
}

export const AUTH_OPTIONS: {
  value: FormAuthStrategy
  label: string
  description: string
}[] = [
  {
    value: 'none',
    label: 'No sign-in',
    description: 'The server is open. Everyone you give access can use it straight away.'
  },
  {
    value: 'user_oauth',
    label: 'Each person signs in — set up automatically',
    description:
      'Each person signs in at the server with their own account. ctxlayer registers itself there, so there is nothing to set up by hand. Works with most current MCP servers.'
  },
  {
    value: 'user_oauth_static',
    label: 'Each person signs in — with an app you register',
    description:
      'For a sign-in service that does not let ctxlayer register itself (GitHub, Microsoft Entra, …): you register one app there and enter its client ID and addresses here. Each person still signs in with their own account.'
  },
  {
    value: 'user_bearer',
    label: 'Each person pastes their own token',
    description: 'Each person creates a personal token at the server and pastes it on their My connections page.'
  },
  {
    value: 'shared_bearer',
    label: 'One shared token for everyone',
    description:
      'You set one token here and every call uses it. People set up nothing — and the server cannot tell them apart.'
  }
]

/** The sign-in type of a row, in the words the form uses. */
export function signInLabel(authStrategy: AuthStrategy, authConfig: UpstreamAuthConfig): string {
  const value = formStrategy(authStrategy, authConfig)
  return AUTH_OPTIONS.find((o) => o.value === value)?.label ?? authStrategy
}

export type ToolsState =
  | { kind: 'loading' }
  | {
      kind: 'ready'
      tools: UpstreamToolSummary[]
      attachedSkills: AttachedSkillRef[]
      attachedDocs: AttachedDocRef[]
    }
  | { kind: 'error'; message: string }

export function explain(err: unknown): string {
  return explainBase(err, {
    403: 'Admin permission required.',
    // slug_taken carries no message; private_upstream / not_private do.
    409: (e) =>
      (e.body as { error?: string } | null)?.error === 'slug_taken'
        ? 'That slug is already taken.'
        : (bodyMessage(e) ?? 'Conflict.'),
    502: (e) => bodyMessage(e) ?? 'Upstream is unreachable or returned an error.',
    400: (e) => bodyMessage(e) ?? 'Server rejected the request.'
  })
}

/**
 * Pull a human-readable message out of an ApiError body when the
 * backend supplied one. Conventions used by ctxlayer's REST: 4xx/5xx
 * bodies look like `{error: "code", hint?: "...", message?: "..."}`.
 * We prefer `hint` (instructive) → `message` (raw) → the `error` code
 * itself (machine-y but better than nothing).
 */
