/**
 * Persist an agent-drafted skill — the tool behind the `save_draft_skill`
 * MCP tool (mcp/session-do.ts). UPSERT semantics so iterating a skill
 * versions ONE artifact instead of spawning duplicates:
 *   - `skillId` given, or a `slug` that matches one of the caller's own
 *     skills → UPDATE it in place (a new revision + refreshed metadata),
 *     reusing the existing skill_revisions history (restorable in the editor).
 *   - otherwise → CREATE a new private draft.
 * Updates are owner-scoped and non-destructive (prior body stays a revision).
 * A published skill can be updated too, but the new body is an UNPUBLISHED
 * change: the org keeps being served the published copy until a person
 * publishes from the SPA (skills/lifecycle.ts). This tool never publishes —
 * an agent must not be able to put text in front of the whole org.
 */

import { SLUG_PREFIX, slugifyBody } from '@ctxlayer/shared'
import type { Env } from '../env'
import {
  createSkill,
  getSkillById,
  getSkillBySlug,
  listSkillRevisions,
  patchSkill,
  recordSkillRevision,
  type SkillWithUsersRow
} from '../db/queries/skills'
import { writeRevisionAndSnapshot as writeSkillRevisionAndSnapshot } from '../storage/skills-r2'
import { lintSkillBody, type LintFinding } from './schema-linter'
import { markdownToBlocks } from './markdown-to-blocks'
import { DRAFTER_PROMPT_VERSION } from './drafter-prompt'
import { audit } from '../audit/log'
import { pinPublishedBeforeWrite } from './lifecycle'
import { metadataLocked } from './publish-policy'
import { newId } from '../db/queries/util'

export interface SaveDraftSkillInput {
  userId: string
  /** Caller's org role. Admins may upsert ANY skill (matching the REST
   *  surface, where writes are owner-or-admin) — without this, an admin
   *  operating under a different identity than a skill's author forked a
   *  suffixed copy instead of revising it (2026-09-03 field case). */
  role?: string
  title: string
  description: string
  /** Skill body as markdown (converted to BlockNote blocks server-side). */
  body: string
  slug?: string
  triggerText?: string
  /** Upstream slugs the skill was drafted against — recorded in drafter_meta
   *  so consumers are warned when they can't reach one (see skill-requires). */
  upstreams?: string[]
  /** Target an existing skill to UPDATE in place (a new version) instead of
   *  creating a duplicate. When omitted, a `slug` that matches one of the
   *  caller's own skills upserts into it. */
  skillId?: string
}

export interface SaveDraftSkillResult {
  id: string
  slug: string
  lintFindings: LintFinding[]
  /** false when an existing skill was updated in place. */
  created: boolean
  /** The (unchanged) status of the skill written to. On 'published' the
   *  save is an unpublished change, not live. */
  status: 'draft' | 'published' | 'archived'
  /** True when title / description / trigger hints were left as they were
   *  because the review policy freezes them for this caller right now. */
  metadataSkipped: boolean
  /** Total revisions after this save — i.e. the version number. */
  version: number
}

/** Thrown when an explicit `skillId` upsert target is missing or not owned. */
export class SaveDraftSkillError extends Error {
  constructor(public code: 'skill_not_found' | 'not_owner') {
    super(code)
  }
}

/** The body shape the revision writer + linter accept (blocks from markdown). */
type SkillContent = { blocks: ReturnType<typeof markdownToBlocks> }

export async function saveDraftSkill(
  env: Env,
  input: SaveDraftSkillInput
): Promise<SaveDraftSkillResult> {
  const content: SkillContent = { blocks: markdownToBlocks(input.body) }
  const target = await resolveUpsertTarget(env, input)
  return target
    ? updateExistingSkill(env, input, target, content)
    : createDraftSkill(env, input, content)
}

/**
 * The skill to update, or null to create. `skillId` is explicit (throws on
 * miss / on a foreign skill for non-admins); otherwise a supplied `slug`
 * that resolves to an upsertable skill updates it. Writes are
 * owner-OR-ADMIN, mirroring the REST surface — for non-admins the tool
 * stays strictly owner-scoped and can never mutate someone else's skill.
 * Both admin paths require an explicit target (skillId, or a deliberately
 * passed slug), so an admin can't collide into a foreign skill by title
 * derivation alone.
 */
async function resolveUpsertTarget(
  env: Env,
  input: SaveDraftSkillInput
): Promise<SkillWithUsersRow | null> {
  const mayEdit = (row: SkillWithUsersRow) =>
    row.created_by === input.userId || input.role === 'admin'
  if (input.skillId) {
    const row = await getSkillById(env, input.skillId)
    if (!row) throw new SaveDraftSkillError('skill_not_found')
    if (!mayEdit(row)) throw new SaveDraftSkillError('not_owner')
    return row
  }
  if (input.slug) {
    const row = await getSkillBySlug(env, normalizeSkillSlug(input.slug))
    if (row && mayEdit(row)) return row
  }
  return null
}

async function updateExistingSkill(
  env: Env,
  input: SaveDraftSkillInput,
  target: SkillWithUsersRow,
  content: SkillContent
): Promise<SaveDraftSkillResult> {
  // Refresh identity; lifecycle state is deliberately untouched.
  // drafter_meta is left as the original provenance. Title / description
  // are served live, so they stay as approved when the review policy
  // freezes them for this caller.
  const metadataSkipped = metadataLocked(env, target, input.role ?? '')
  if (!metadataSkipped) {
    await patchSkill(env, target.id, {
      title: input.title,
      description: input.description,
      triggerText: input.triggerText
    })
  }
  await pinPublishedBeforeWrite(env, target)
  await writeRevision(env, target.id, input.userId, content)
  const lintFindings = await lintQuietly(env, target.id, content, input)
  await audit(env, {
    actorId: input.userId,
    action: 'skill.update',
    target: target.id,
    meta: {
      source: 'mcp',
      draftedBy: 'agent',
      // Flag admin edits of skills the actor doesn't own, so the audit
      // trail distinguishes them from ordinary self-edits.
      ...(target.created_by !== input.userId ? { adminEdit: true } : {})
    }
  })
  const version = (await listSkillRevisions(env, target.id)).length
  return {
    id: target.id,
    slug: target.slug,
    lintFindings,
    created: false,
    status: target.status,
    version,
    metadataSkipped
  }
}

async function createDraftSkill(
  env: Env,
  input: SaveDraftSkillInput,
  content: SkillContent
): Promise<SaveDraftSkillResult> {
  const row = await createSkill(env, {
    slug: input.slug ? normalizeSkillSlug(input.slug) : undefined,
    title: input.title,
    description: input.description,
    triggerText: input.triggerText,
    status: 'draft',
    visibility: 'private',
    drafterMeta: {
      from: 'mcp+agent',
      promptVersion: DRAFTER_PROMPT_VERSION,
      draftedAt: Math.floor(Date.now() / 1000),
      ...(input.upstreams && input.upstreams.length > 0 ? { upstreams: input.upstreams } : {})
    },
    createdBy: input.userId
  })
  await writeRevision(env, row.id, input.userId, content)
  const lintFindings = await lintQuietly(env, row.id, content, input)
  await audit(env, {
    actorId: input.userId,
    action: 'skill.create',
    target: row.id,
    meta: { source: 'mcp', draftedBy: 'agent' }
  })
  return {
    id: row.id,
    slug: row.slug,
    lintFindings,
    created: true,
    status: 'draft',
    version: 1,
    metadataSkipped: false
  }
}

async function writeRevision(
  env: Env,
  skillId: string,
  authorId: string,
  content: SkillContent
): Promise<void> {
  const revisionId = newId()
  const put = await writeSkillRevisionAndSnapshot(env, skillId, revisionId, content)
  await recordSkillRevision(env, {
    skillId,
    revisionId,
    authorId,
    r2Key: put.key,
    byteSize: put.byteSize,
    contentHash: put.contentHash
  })
}

/** Lint after persist — warning-only, never blocks or throws the save. */
async function lintQuietly(
  env: Env,
  skillId: string,
  content: SkillContent,
  caller: Pick<SaveDraftSkillInput, 'userId' | 'role'>
): Promise<LintFinding[]> {
  try {
    return await lintSkillBody(env, skillId, content, {
      userId: caller.userId,
      role: caller.role ?? ''
    })
  } catch (err) {
    console.error('skill linter failed (non-fatal):', err)
    return []
  }
}

/**
 * Coerce an agent-supplied slug to the enforced `sk-<body>` shape (the same
 * normalisation the CLI applied): strip any existing prefix so we don't
 * double it, re-slugify the body, then re-prefix and cap at the SkillSlug
 * max. Omit `slug` entirely to let `createSkill` derive `sk-<title>`.
 */
function normalizeSkillSlug(raw: string): string {
  const prefix = `${SLUG_PREFIX.skill}-`
  const body = raw.startsWith(prefix) ? raw.slice(prefix.length) : raw
  return `${prefix}${slugifyBody(body, 64 - prefix.length)}`
}
