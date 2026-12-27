import type { OAuthHelpers } from '@cloudflare/workers-oauth-provider'

/**
 * Typed wrangler bindings. Anything reachable through `env` in a Worker
 * handler is declared here. Never read `process.env` — Workers don't have it.
 */
export interface Env {
  // Static vars (wrangler.toml [vars])
  PUBLIC_BASE_URL: string
  // Public base URL of the MCP surface, when it differs from PUBLIC_BASE_URL —
  // e.g. a dedicated `mcp.<tenant>` host fronting the same Worker (the browser
  // host may be fully Access-gated and thus unusable by machine MCP clients).
  // Surfaced via /api/config as `mcpBaseUrl`; empty/unset ⇒ falls back to
  // PUBLIC_BASE_URL. Not a secret; injected as a [var] by the deploy.
  MCP_PUBLIC_URL?: string
  // Origin of the artifact host, e.g. `https://artifacts.<deployment>`: a
  // second hostname on this Worker that serves only `/_artifact/*`. Must differ
  // from the app host. Empty/unset ⇒ artifact hosting is off. Read it through
  // artifactHostUrl() (util/artifact-host.ts). Not a secret.
  ARTIFACT_PUBLIC_URL?: string
  // 'on' lets the owner of an artifact give it a public link: one version, open
  // to anyone without signing in. Anything else = off, and existing links stop.
  // Read it through publicLinksOn() (artifacts/public-links.ts). Not a secret.
  ARTIFACT_PUBLIC_LINKS?: string
  ALLOWED_GOOGLE_HD: string
  ALLOWED_GOOGLE_EMAILS: string
  ALLOWED_GITHUB_ORG: string
  ALLOWED_GITHUB_USERS: string
  ADMIN_EMAILS: string
  // Admission policy (plan L). 'open_domain' (default / unset) = legacy
  // env-allowlist behaviour; 'request' = domain match lands pending;
  // 'invite' = invite/join-code only. Parsed via parseAccessPolicy().
  ACCESS_POLICY?: string
  // Who may publish a skill to the org. 'open' (default / unset) = any
  // author publishes their own skill directly; 'review' = a non-admin's
  // publish files a request an admin approves. Parsed via
  // parsePublishPolicy() (skills/publish-policy.ts). Not a secret.
  SKILL_PUBLISH_POLICY?: string
  // Cloudflare Access (Zero Trust) trust mode. When the app is deployed behind
  // Cloudflare Access, set BOTH of these to accept the edge-asserted identity
  // (the Cf-Access-Jwt-Assertion header) as a sign-in source — see
  // auth/cf-access.ts. Neither is a secret; both are injected as [vars] by the
  // deploy. Unset ⇒ Access trust is off and only the IdP/cookie path runs.
  CF_ACCESS_TEAM_DOMAIN?: string // e.g. 'myteam.cloudflareaccess.com'
  CF_ACCESS_AUD?: string // the Access application's AUD tag
  // People search by name (people/access-directory.ts): the Cloudflare account
  // id and an API token with only `Access: Users Read`. Both are set with
  // `wrangler secret put`. Unset ⇒ search covers ctxlayer's own accounts only.
  CF_ACCESS_ACCOUNT_ID?: string
  CF_ACCESS_API_TOKEN?: string
  // Consent interstitial escape hatch (July review §1e). By default,
  // /oauth/authorize shows an approve/deny page even to Access-verified
  // users. Set to '1'/'true' on deploys that treat the Access gate itself
  // as consent to restore zero-click MCP authorization. Ignored unless
  // Access trust is configured. Not a secret; injected as a [var].
  OAUTH_CONSENT_SKIP_VIA_ACCESS?: string
  // Org-facing alias for this gateway ("Northwind MCP") — the name the org gave
  // the connector in its MCP client config. Woven into the MCP server
  // instructions so the model knows the alias and "ctxlayer" denote the same
  // gateway (client-side org instructions reference the alias). Truncated to
  // MAX_GATEWAY_ALIAS chars; empty/unset ⇒ no alias clause. Not a secret.
  GATEWAY_ALIAS?: string
  // Sender of notification emails, e.g. `notifications@notify.example.com`, on a
  // domain set up in Cloudflare Email Service. Needs the EMAIL binding. Unset ⇒
  // no email: notifications are only in the app. Not a secret.
  EMAIL_FROM?: string
  // Kill switch for the stateless MCP lane (protocol revision 2026-07-28;
  // mcp/stateless/handler.ts). Unset/empty ⇒ ON. 'off' / '0' / 'false' ⇒
  // every /mcp request is served by the session lane (McpSessionDO), as
  // before the stateless lane existed. Not a secret.
  MCP_STATELESS_LANE?: string
  // Build provenance, injected by the `deploy` script via `--var`.
  // Empty in local dev / a bare `wrangler deploy`.
  GIT_SHA: string
  BUILT_AT: string

  // Secrets (.dev.vars locally, `wrangler secret put` in deploys)
  GOOGLE_CLIENT_ID: string
  GOOGLE_CLIENT_SECRET: string
  GITHUB_CLIENT_ID: string
  GITHUB_CLIENT_SECRET: string
  ENCRYPTION_KEY: string
  SESSION_COOKIE_SECRET: string
  // Optional operator-alert webhook (Slack/Discord/generic incoming webhook).
  // When set, `ops/alert.ts notify()` POSTs cron/queue/poison failures here so
  // they're not buried in pull-only logs. Unset ⇒ alerting is a no-op.
  ALERT_WEBHOOK_URL?: string

  // Resource bindings
  DB: D1Database
  OAUTH_KV: KVNamespace
  DOCS_BUCKET: R2Bucket
  DOCS_INDEX: VectorizeIndex
  // Optional second Vectorize index holding the lexical (hashing-trick)
  // vectors for hybrid keyword recall (rag/lexical-embed.ts). Optional so
  // the code guards on its presence and degrades to dense-only when the
  // index/binding isn't provisioned yet.
  DOCS_LEXICAL_INDEX?: VectorizeIndex
  AI: Ai
  USAGE_QUEUE: Queue
  DOC_REINDEX_QUEUE: Queue
  GIT_SYNC_QUEUE: Queue
  JOBS_QUEUE: Queue
  // Cloudflare Email Service; see EMAIL_FROM and notifications/email.ts.
  EMAIL?: SendEmail
  // Limits visits to public artifact pages, per address. Absent = no limit.
  PUBLIC_PAGE_LIMITER?: { limit(options: { key: string }): Promise<{ success: boolean }> }
  MCP_SESSION_DO: DurableObjectNamespace
  DOC_ROOM_DO: DurableObjectNamespace

  // Injected at runtime by @cloudflare/workers-oauth-provider so the
  // defaultHandler can parse authorize requests, look up clients, and
  // complete grants via `env.OAUTH_PROVIDER.completeAuthorization(...)`.
  OAUTH_PROVIDER: OAuthHelpers
}

/**
 * Token-derived properties attached to each authenticated MCP request.
 * Set by `provider.completeAuthorization({props})` in the IdP callback;
 * read by the McpAgent via `ctx.props` per request.
 */
export interface McpProps extends Record<string, unknown> {
  userId: string
  email: string
  role: 'user' | 'admin'
}
