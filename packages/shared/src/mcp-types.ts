import { z } from 'zod'
import { AuthStrategy } from './upstream-auth-strategy'
import { SupportedTransport } from './upstream-api'

// ---- MCP built-in tool output contracts ----------------------------------
// These are the exact shapes the MCP server serialises from
// `mcp/session-do.ts` + `mcp/tools-proxy.ts`. The worker producers are typed
// against them (compile-time) so the agent-facing wire contract can't silently
// drift from the schema an external MCP client would rely on.

export const McpAttachedSkillRef = z.object({ slug: z.string(), title: z.string() })
export type McpAttachedSkillRef = z.infer<typeof McpAttachedSkillRef>

export const McpAttachedDocRef = z.object({
  // `id` is the canonical handle `get_doc` expects; `slug` is human-friendly.
  id: z.string(),
  slug: z.string(),
  title: z.string()
})
export type McpAttachedDocRef = z.infer<typeof McpAttachedDocRef>

/** One entry from `list_upstreams`. */
export const McpUpstreamEntry = z.object({
  slug: z.string(),
  displayName: z.string(),
  transport: SupportedTransport,
  // The one field to branch on. `ready` = callable now; `needs_reauth` = the
  // user's authorization died (its refresh was permanently rejected);
  // `not_connected` = the user never authorized this upstream. Only `ready`
  // upstreams can be called.
  status: z.enum(['ready', 'needs_reauth', 'not_connected']),
  // True ONLY when status is `ready` — never alongside needsReauth (a dead
  // credential row on file is not a connection).
  connected: z.boolean(),
  // Kept for clients that keyed on it before `status` existed.
  needsReauth: z.boolean().optional(),
  // Agent-facing explanation on every non-ready entry (why + how to recover)
  // and on a ready entry whose authorization is about to hit the provider's
  // absolute lifetime.
  note: z.string().optional(),
  // Tools CALLABLE right now: 0 unless status is `ready`, so an agent can't
  // plan work against a count it cannot execute (2026-08-27 Datadog field
  // finding). The catalogue size behind a non-ready upstream is
  // `availableTools`.
  toolsCount: z.number(),
  // Present on non-ready entries: how many tools the upstream offers once
  // the user (re)authorizes it.
  availableTools: z.number().optional(),
  // Present when the upstream has a configured absolute grant lifetime:
  // ISO timestamp the provider is expected to drop this authorization at,
  // and whole days left. Refreshing does not extend it — only renewing the
  // authorization at /app/upstreams does.
  authExpiresAt: z.string().optional(),
  authExpiresInDays: z.number().optional(),
  requiresAuth: AuthStrategy.optional(),
  // Whole-upstream attachments (curated playbooks / reference docs). Always
  // present (default empty) so clients can rely on the field.
  attached_skills: z.array(McpAttachedSkillRef),
  attached_docs: z.array(McpAttachedDocRef)
})
export type McpUpstreamEntry = z.infer<typeof McpUpstreamEntry>

export const McpListUpstreamsResult = z.array(McpUpstreamEntry)
export type McpListUpstreamsResult = z.infer<typeof McpListUpstreamsResult>

// ---- describe_upstream: one upstream's tools by their native names --------
// `list_upstreams` reports a tool COUNT only; `describe_upstream(slug)` is the
// lazy drill-in that surfaces the actual tools BY THEIR NATIVE upstream names,
// grouped by the upstream's own first-underscore family prefix, each with its
// callable mangled `<slug>__<tool>` name + a one-line summary. Cache-only (no
// upstream dial), ACL-filtered to what the caller can actually call.

/** One tool in `describe_upstream`. */
export const McpUpstreamToolEntry = z.object({
  // Native upstream tool name, verbatim (e.g. "wit_work_item").
  name: z.string(),
  // The agent-callable mangled name (e.g. "up-ado__wit_work_item").
  call: z.string(),
  // Sanitized one-line gloss of the tool's description; may be ''.
  summary: z.string(),
  // Org-curated playbooks/docs attached to THIS specific tool (the skill→
  // (upstream,tool) and doc→(upstream,tool) attachments), surfaced as DATA the
  // agent may consult via get_skill / get_doc — not an instruction. This is the
  // structured home for per-tool bindings that formerly rode an imperative
  // suffix on the tool description. Whole-upstream attachments live on
  // `list_upstreams`, not here. Always present (default empty) so clients can
  // rely on the field.
  attached_skills: z.array(McpAttachedSkillRef),
  attached_docs: z.array(McpAttachedDocRef)
})
export type McpUpstreamToolEntry = z.infer<typeof McpUpstreamToolEntry>

/** A family group in `describe_upstream`. */
export const McpUpstreamToolGroup = z.object({
  // First-underscore prefix of the (slug-collapsed) tool name. '' = no prefix;
  // the name is self-describing and the tool is ungrouped.
  family: z.string(),
  tools: z.array(McpUpstreamToolEntry)
})
export type McpUpstreamToolGroup = z.infer<typeof McpUpstreamToolGroup>

/** `describe_upstream` result. */
export const McpUpstreamTools = z.object({
  slug: z.string(),
  displayName: z.string(),
  // Count of tools VISIBLE TO YOU (after per-tool ACL). May be smaller than
  // `list_upstreams.toolsCount`, which is the raw cached count.
  toolsCount: z.number(),
  // Whole-upstream (tool_name='') org playbooks/docs governing this upstream —
  // the SAME set `list_upstreams` reports, mirrored here so a drill-in via
  // describe_upstream shows the upstream's playbooks alongside its tools
  // without a second call. Per-tool attachments live on each tool entry
  // (`groups[].tools[].attached_*`). Always present (default empty).
  attached_skills: z.array(McpAttachedSkillRef),
  attached_docs: z.array(McpAttachedDocRef),
  groups: z.array(McpUpstreamToolGroup)
})
export type McpUpstreamTools = z.infer<typeof McpUpstreamTools>

/** One attachment pointer on a skill (from `list_skills`). */
export const McpSkillAttachment = z.object({
  upstream_slug: z.string(),
  tool_name: z.string().nullable()
})
export type McpSkillAttachment = z.infer<typeof McpSkillAttachment>

/** One entry from `list_skills`. */
export const McpSkillSummary = z.object({
  slug: z.string(),
  name: z.string(),
  title: z.string(),
  description: z.string(),
  attached_to: z.array(McpSkillAttachment),
  // Upstream slugs this skill depends on (its attachments + the upstreams it
  // was drafted against). `missing_upstreams` is the subset the CALLER can't
  // currently reach — connect them before following the skill.
  requires_upstreams: z.array(z.string()),
  missing_upstreams: z.array(z.string()),
  // Present (true) only on the caller's OWN skill that is not live to the
  // org: nobody else can see or load it. Absent on published skills.
  own_draft: z.boolean().optional()
})
export type McpSkillSummary = z.infer<typeof McpSkillSummary>

export const McpListSkillsResult = z.array(McpSkillSummary)
export type McpListSkillsResult = z.infer<typeof McpListSkillsResult>

/**
 * One entry in `list_my_context.restrictedTools`: a tool the caller can
 * see the upstream for but is NOT allowed to call (it's locked to other
 * principals). `requires` lists the role/team/product ids that WOULD
 * grant it, so the agent can tell the user what access to request rather
 * than hitting a blank "tool not found". The tool is hidden from
 * tools/list — this advisory is its only signal it exists.
 */
export const McpRestrictedTool = z.object({
  upstream: z.string(),
  tool: z.string(),
  requires: z.object({
    roles: z.array(z.string()),
    teams: z.array(z.string()),
    products: z.array(z.string())
  })
})
export type McpRestrictedTool = z.infer<typeof McpRestrictedTool>

/**
 * One active user in `active_users`: a signed-in user who made at least one
 * MCP tool call within the look-back window. `lastSeen` is the epoch-seconds
 * timestamp of their most recent call in the window; `calls` counts their
 * tool calls over it. `email`/`name` are null for a usage row whose user was
 * since hard-deleted (the LEFT JOIN misses).
 */
export const McpActiveUser = z.object({
  userId: z.string(),
  email: z.string().nullable(),
  name: z.string().nullable(),
  calls: z.number(),
  lastSeen: z.number()
})
export type McpActiveUser = z.infer<typeof McpActiveUser>

/**
 * `active_users` result (admin-only). `activeUserCount` is the number of
 * DISTINCT users active in the window; `users` lists them most-active-first.
 * `since` is the inclusive epoch-seconds lower bound the window resolved to;
 * `windowSeconds` is its length after clamping to [1h, 30d] (the raw
 * usage-event retention floor).
 */
export const McpActiveUsers = z.object({
  windowSeconds: z.number(),
  since: z.number(),
  activeUserCount: z.number(),
  users: z.array(McpActiveUser)
})
export type McpActiveUsers = z.infer<typeof McpActiveUsers>

/**
 * `list_my_context` result. Every array holds ids/slugs (not objects):
 * `teams`/`products`/`defaultScope.*` are ids; `accessibleUpstreams` are
 * slugs. Mirrors `resolveUserScope` + `accessibleSlugs` in the worker.
 */
export const McpMyContext = z.object({
  teams: z.array(z.string()),
  products: z.array(z.string()),
  accessibleUpstreams: z.array(z.string()),
  // Tools hidden from the caller by per-tool ACL, with what would unlock
  // them. Empty when nothing the caller can see is locked against them.
  restrictedTools: z.array(McpRestrictedTool),
  defaultScope: z.object({
    teams: z.array(z.string()),
    products: z.array(z.string())
  })
})
export type McpMyContext = z.infer<typeof McpMyContext>
