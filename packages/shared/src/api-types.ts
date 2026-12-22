/**
 * Request/response schemas for the `/api/*` REST surface.
 *
 * SCOPE: `/api/*` is an INTERNAL contract for the bundled React SPA — it is
 * not a versioned, stable public API, and may change without notice between
 * releases. External integrators should use the MCP surface (`/mcp`)
 * and the OAuth provider, which are the supported, discoverable contracts.
 */
import { z } from 'zod'
import { AccessPolicy } from './entitlement'

// Known roles; we keep the enum closed because role drives admin gating.
// Adding a role is a deliberate schema migration.
export const Role = z.enum(['user', 'admin'])
export type Role = z.infer<typeof Role>

// Identity providers. Known IdPs are validated strictly; unknown values
// fall through as `z.string()` so adding an OIDC provider in M5 doesn't
// break existing clients that haven't redeployed.
export const KnownIdp = z.enum(['google', 'github'])
export type KnownIdp = z.infer<typeof KnownIdp>
export const Idp = z.union([KnownIdp, z.string()])
export type Idp = z.infer<typeof Idp>

export const HealthResponse = z.object({
  ok: z.boolean(),
  version: z.string(),
  builtAt: z.string(),
  dependencies: z.array(
    z.object({
      name: z.string(),
      ok: z.boolean(),
      latencyMs: z.number().optional(),
      // No longer emitted (2026-08-28): failure detail is logged
      // server-side only — /api/health is a public, Access-bypassed
      // surface. Kept optional so older worker responses still parse.
      error: z.string().optional()
    })
  )
})
export type HealthResponse = z.infer<typeof HealthResponse>

// `.nullish()` so that the Worker can either send `null` or omit the
// field entirely (JSON.stringify drops undefined). The previous
// `.nullable()` rejected payloads that omitted the key and caused the
// SPA to bounce to /sign-in on any user without a display name.
export const MeResponse = z.object({
  id: z.string(),
  // GitHub allows users with no public email; accept any non-empty
  // string. The actual email-shape validation happens server-side at
  // sign-in time.
  email: z.string().min(1),
  name: z.string().nullish(),
  avatarUrl: z.string().nullish(),
  role: Role,
  idp: Idp,
  lastSeenAt: z.number().nullish()
})
export type MeResponse = z.infer<typeof MeResponse>

export const VersionResponse = z.object({
  gitSha: z.string(),
  builtAt: z.string()
})
export type VersionResponse = z.infer<typeof VersionResponse>

// `/api/config` — public, drives SPA sign-in UI.
export const ConfigResponse = z.object({
  idps: z.array(KnownIdp),
  publicBaseUrl: z.string(),
  // Public base URL of the MCP surface. Equals publicBaseUrl on single-host
  // deployments; on deployments with a dedicated MCP host (e.g. behind Access,
  // where the browser host is fully gated and unusable by machine clients) this
  // is that separate host. The MCP-setup page builds the connect URL from this,
  // not publicBaseUrl. Optional for forward/backward compat across deploy skew —
  // readers fall back to publicBaseUrl when absent.
  mcpBaseUrl: z.string().optional(),
  // Admission policy. The sign-in page shows a join-code input when this
  // is `invite`. `.catch` keeps an older SPA bundle working if the field
  // is ever absent.
  accessPolicy: AccessPolicy.catch('open_domain'),
  // True when the deployment trusts Cloudflare Access as a sign-in source
  // (CF_ACCESS_* configured). The sign-in page then offers "continue with
  // your organization sign-in" — on Access-only deploys (no IdP allowlists,
  // e.g. Entra-gated tenants) it is the ONLY way back in after sign-out.
  // Optional for deploy-skew compat — readers treat absent as false.
  accessSso: z.boolean().optional(),
  // True when this deployment hosts artifacts (ARTIFACT_PUBLIC_URL is set).
  // The SPA shows the Artifacts menu entry only then. Absent reads as false.
  artifacts: z.boolean().optional()
})
export type ConfigResponse = z.infer<typeof ConfigResponse>
