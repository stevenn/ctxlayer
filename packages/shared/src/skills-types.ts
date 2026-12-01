import { z } from 'zod'
import { UserSummary, DocContent } from './docs-types'
import { prefixedSlug } from './slug'

// SKILL.md-safe identifier. Lowercase, digits, internal hyphens; 1..64
// chars; must not start or end with '-'. Stricter than DocSlug (max 96)
// because Claude Code uses this verbatim as the SKILL.md `name:`
// frontmatter field and as the on-disk directory name under
// ~/.claude/skills/ctxlayer/<slug>/SKILL.md.
export const SkillSlug = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'lowercase, digits and dashes only')
export type SkillSlug = z.infer<typeof SkillSlug>

/** Cap on an imported SKILL.md (characters). */
export const SKILL_IMPORT_MAX_CHARS = 200_000

// The two stored columns behind a skill's lifecycle. The API only produces
// three pairs — draft+private (the author's working draft), published+org
// (live to the org), archived+private (retired) — and moves between them
// through the lifecycle endpoint, never by patching a column. Older rows can
// hold other pairs (org+draft, private+published); `skillLifecycleState`
// reads those as not live, which is also how the read gate treats them:
//   readable = admin OR created_by=caller OR (visibility='org' AND
//   status='published')  — apps/worker/src/skills/skill-access.ts.
// The owner (and admins) can load a not-yet-live skill over MCP with
// get_skill, so a draft can be tested before it is published.
export const SkillStatus = z.enum(['draft', 'published', 'archived'])
export type SkillStatus = z.infer<typeof SkillStatus>

export const SkillVisibility = z.enum(['private', 'org'])
export type SkillVisibility = z.infer<typeof SkillVisibility>

// The one lifecycle a person sees, derived from the two columns.
export const SkillLifecycleState = z.enum(['draft', 'published', 'archived'])
export type SkillLifecycleState = z.infer<typeof SkillLifecycleState>

export function skillLifecycleState(s: {
  status: SkillStatus
  visibility: SkillVisibility
}): SkillLifecycleState {
  if (s.status === 'archived') return 'archived'
  return s.status === 'published' && s.visibility === 'org' ? 'published' : 'draft'
}

// Review gate (SKILL_PUBLISH_POLICY=review): '' = nothing outstanding,
// 'pending' = a publish request awaits an admin, 'rejected' = the last
// request was turned down (see the detail's `reviewNote`).
export const SkillReviewState = z.enum(['', 'pending', 'rejected'])
export type SkillReviewState = z.infer<typeof SkillReviewState>

// One upstream-tool reference attached to a skill. tool_name empty
// string means the attachment is to the whole upstream (shows on
// the upstream's MCP row), not a specific tool.
export const SkillAttachmentRef = z.object({
  upstreamId: z.string(),
  upstreamSlug: z.string(),
  toolName: z.string()
})
export type SkillAttachmentRef = z.infer<typeof SkillAttachmentRef>

// Summary row for /api/skills (and admin/skills table). Mirrors
// DocSummary shape; no folder/lock fields (skills don't have those).
export const SkillSummary = z.object({
  id: z.string(),
  slug: SkillSlug,
  title: z.string(),
  description: z.string(),
  status: SkillStatus,
  visibility: SkillVisibility,
  createdAt: z.number(),
  updatedAt: z.number(),
  createdBy: UserSummary.nullish(),
  updatedBy: UserSummary.nullish(),
  // Reserved for M8: true when an attached upstream tool's schema
  // changed after this skill's updated_at. M7a always emits false;
  // M8 wires the join.
  isStale: z.boolean().optional(),
  // Publishing. All three are author-side facts: they are blanked ('' /
  // false) for a caller who can only read the skill.
  //   hasUnpublishedChanges — live, and the working copy differs from the
  //     copy the org is served.
  reviewState: SkillReviewState.default(''),
  hasUnpublishedChanges: z.boolean().default(false),
  publishedAt: z.number().nullish()
})
export type SkillSummary = z.infer<typeof SkillSummary>

export const SkillDetail = SkillSummary.extend({
  triggerText: z.string(),
  currentRevId: z.string().nullish(),
  attachments: z.array(SkillAttachmentRef),
  // M8: opaque JSON blob set by the drafting flow (CLI's draft-skill
  // command). Null for manually-authored skills. Shape validated via
  // DrafterMeta in draft-context-types.ts when the SPA reads it.
  drafterMeta: z.unknown().nullable(),
  // Whether the CALLER may edit this skill (owner or admin). A reader gets
  // the published copy and a read-only view.
  canWrite: z.boolean().default(false),
  // True when the caller's publish would file a review request instead of
  // going live (review policy, caller is not an admin).
  publishNeedsReview: z.boolean().default(false),
  // True when the caller may not change title / description / trigger hints
  // right now: under the review policy those are part of what an admin
  // approved, so they are frozen for a non-admin while live or in review.
  metadataLocked: z.boolean().default(false),
  reviewNote: z.string().default(''),
  reviewRequestedAt: z.number().nullish()
})
export type SkillDetail = z.infer<typeof SkillDetail>

export const CreateSkillRequest = z.object({
  // If omitted, the server derives `sk-<slugified-title>` and appends a
  // suffix on collision (same algorithm as createDoc). If provided, must
  // carry the `sk-` prefix.
  slug: prefixedSlug('skill').optional(),
  title: z.string().min(1).max(200),
  description: z.string().min(1).max(500),
  triggerText: z.string().max(500).optional(),
  // A new skill is always a private draft; it goes live only through the
  // lifecycle endpoint, which runs the pre-publish checks and review gate.
  // Initial body as markdown (the "Import SKILL.md" path). Frontmatter, if
  // any, is stripped server-side. Ignored when `content` is given.
  bodyMd: z.string().max(SKILL_IMPORT_MAX_CHARS).optional(),
  // M8: opaque drafter metadata bag set by the CLI's draft-skill
  // command. Unparsed at the API boundary so additive fields don't
  // require schema bumps; the SPA validates shape on read.
  drafterMeta: z.unknown().optional(),
  // M8: BlockNote body to persist alongside the create (so the
  // drafting CLI doesn't need a follow-up PUT /content roundtrip).
  // If omitted, skill starts with an empty body.
  content: z.object({ blocks: z.array(z.unknown()) }).optional()
})
export type CreateSkillRequest = z.infer<typeof CreateSkillRequest>

export const UpdateSkillRequest = z.object({
  // Slug is immutable after creation: it's the public, agent-facing
  // identifier (MCP resource `mcp://ctxlayer/skills/{slug}`, get_skill
  // lookup, and the on-disk `<slug>/SKILL.md` from `ctxlayer pull`).
  // Renaming would orphan every one of those — so it's never patched.
  title: z.string().min(1).max(200).optional(),
  description: z.string().min(1).max(500).optional(),
  triggerText: z.string().max(500).optional()
  // No status / visibility: see SkillLifecycleRequest.
})
export type UpdateSkillRequest = z.infer<typeof UpdateSkillRequest>

// ----- lifecycle + review -------------------------------------------------

// The only way a skill changes lifecycle state.
//   publish   — go live with the current working copy (first publish, or
//               "publish changes"). Under the review policy a non-admin's
//               publish files a request instead.
//   unpublish — back to a private draft.
//   archive   — retire.  restore — archived → private draft.
//   withdraw  — cancel a pending request / dismiss a rejection.
export const SkillLifecycleAction = z.enum(['publish', 'unpublish', 'archive', 'restore', 'withdraw'])
export type SkillLifecycleAction = z.infer<typeof SkillLifecycleAction>

export const SkillLifecycleRequest = z.object({ action: SkillLifecycleAction })
export type SkillLifecycleRequest = z.infer<typeof SkillLifecycleRequest>

// One pre-publish finding. An 'error' blocks the publish (422); a 'warning'
// rides along on a successful one.
export const SkillPublishIssue = z.object({
  code: z.enum(['empty_body', 'not_native_loadable', 'unknown_tool', 'unknown_upstream']),
  severity: z.enum(['error', 'warning']),
  message: z.string()
})
export type SkillPublishIssue = z.infer<typeof SkillPublishIssue>

export const SkillLifecycleResult = z.object({
  // 'pending' = the publish was filed for review rather than applied.
  outcome: z.enum(['published', 'pending', 'draft', 'archived']),
  warnings: z.array(SkillPublishIssue)
})
export type SkillLifecycleResult = z.infer<typeof SkillLifecycleResult>

export const SkillPublishBlocked = z.object({
  error: z.literal('publish_blocked'),
  issues: z.array(SkillPublishIssue)
})
export type SkillPublishBlocked = z.infer<typeof SkillPublishBlocked>

// What an admin reviews: the candidate exactly as it would go live, and the
// copy currently live (null on a first publish).
export const SkillReviewDetail = z.object({
  title: z.string(),
  description: z.string(),
  triggerText: z.string(),
  candidateMd: z.string(),
  publishedMd: z.string().nullable(),
  requestedAt: z.number().nullable(),
  requestedBy: UserSummary.nullish()
})
export type SkillReviewDetail = z.infer<typeof SkillReviewDetail>

export const SkillReviewDecision = z.object({
  decision: z.enum(['approve', 'reject']),
  // Shown to the author on a rejection.
  note: z.string().max(1000).optional()
})
export type SkillReviewDecision = z.infer<typeof SkillReviewDecision>

// Reuse DocContent shape — skill body is the same BlockNote block tree.
export { DocContent as SkillContent }

// CLI pull export. Each entry is everything the CLI needs to write a
// SKILL.md file. `name` is the SKILL.md frontmatter `name:` value
// (= ctxlayer slug); `description` is the SKILL.md `description:`.
// `bodyMd` is the body rendered to markdown server-side so the CLI
// doesn't need a BlockNote renderer.
export const SkillExportEntry = z.object({
  slug: SkillSlug,
  name: SkillSlug,
  description: z.string(),
  triggerText: z.string(),
  bodyMd: z.string()
})
export type SkillExportEntry = z.infer<typeof SkillExportEntry>

export const SkillExportResponse = z.object({
  skills: z.array(SkillExportEntry)
})
export type SkillExportResponse = z.infer<typeof SkillExportResponse>

// Same shape as a doc revision — alias the docs schema (both the value
// and the inferred type travel with this re-export).
export { RevisionSummary as SkillRevisionSummary } from './docs-types'

// M8: schema-reference linter finding. Server-side warning, never
// blocks save. SPA renders as a yellow strip above the editor.
export const SkillLintFinding = z.object({
  // Keep in lockstep with skills/schema-linter.ts LintFinding — the
  // response-side pin on PUT content is what catches drift here (the
  // linter shipped 'mangled_reference' in 2026-06 and this schema
  // silently lagged until 2026-08).
  kind: z.enum(['unknown_upstream', 'unknown_tool', 'mangled_reference']),
  reference: z.string(),
  upstreamSlug: z.string().nullable(),
  toolName: z.string().nullable()
})
export type SkillLintFinding = z.infer<typeof SkillLintFinding>

export const SkillContentSaveResult = z.object({
  revisionId: z.string(),
  byteSize: z.number(),
  contentHash: z.string(),
  lintFindings: z.array(SkillLintFinding)
})
export type SkillContentSaveResult = z.infer<typeof SkillContentSaveResult>
