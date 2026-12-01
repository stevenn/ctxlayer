/**
 * Skill read helper for the agent-facing MCP surface. Lives apart from
 * skill-mcp.ts so both the canonical surface (list_skills/get_skill +
 * `mcp://ctxlayer/skills/{slug}`) and the `skill://` surface (skill-extension.ts) can
 * import it without a circular dependency. SKILL.md text comes from the
 * shared renderer in skills/skill-md.ts.
 */

import { SkillSlug, mangleToolName } from '@ctxlayer/shared'
import type { Env } from '../env'
import {
  listAttachmentsForSkills,
  type SkillAttachmentRow
} from '../db/queries/skill-attachments'
import { getSkillBySlug, listPublishedSkills, type SkillWithUsersRow } from '../db/queries/skills'
import { readPublishedBody, readSnapshot } from '../storage/skills-r2'
import { canWriteSkill } from '../skills/skill-access'
import { renderBlocksToMarkdown } from '../rag/markdown'
import { renderSkillMd } from '../skills/skill-md'

/** Agent Skills cap on a skill's frontmatter `description`. */
export const MAX_SKILL_DESCRIPTION = 1024

/** Tool patterns named in the clause before collapsing into `+N more`. */
const MAX_CLAUSE_REFS = 4

/** An upstream tool name safe to quote in a description (it is upstream-chosen text). */
const SAFE_TOOL_NAME = /^[A-Za-z0-9_.-]{1,64}$/

const codePoints = (s: string) => [...s].length

/**
 * The author's description plus a clause naming the upstream tools the org
 * attached this skill to: "Load before calling `up-ado__*` tools."
 *
 * A host with its own skill loader decides when to load a skill from its
 * description ALONE — it never sees ctxlayer's attachment table. Without the
 * clause the "this playbook is for that upstream" binding exists only in the
 * server instructions and the first-result hint, i.e. in the channels native
 * skill loading is meant to replace. Attachments are org-wide, so the
 * description (and the digest hosts bind approval to) is the same for every
 * caller. The clause is dropped rather than truncated when it would push the
 * description past the Agent Skills cap.
 */
export function describeWithUpstreams(
  description: string,
  attachments: Array<Pick<SkillAttachmentRow, 'upstream_slug' | 'tool_name'>>
): string {
  const base = description.trim()
  if (!base) return description
  const whole = new Set(attachments.filter((a) => a.tool_name === '').map((a) => a.upstream_slug))
  const refs = [
    ...[...whole].map((slug) => `\`${slug}__*\``),
    ...attachments
      .filter((a) => a.tool_name !== '' && !whole.has(a.upstream_slug))
      .filter((a) => SAFE_TOOL_NAME.test(a.tool_name))
      .map((a) => `\`${mangleToolName(a.upstream_slug, a.tool_name)}\``)
  ]
  if (refs.length === 0) return description
  const named = refs.slice(0, MAX_CLAUSE_REFS)
  const extra = refs.length - named.length
  const clause = `Load before calling ${named.join(', ')}${extra > 0 ? ` +${extra} more` : ''} tools.`
  const out = `${base}${/[.!?]$/.test(base) ? '' : '.'} ${clause}`
  return codePoints(out) <= MAX_SKILL_DESCRIPTION ? out : description
}

/**
 * Whether the MCP Skills extension can serve this skill: its slug is a valid
 * Agent Skills name and its description is within the cap. (Everything else
 * the extension checks is guaranteed by our own renderer.) A skill that fails
 * stays on `list_skills` / `get_skill` and the prompt surface.
 */
export function servableOverExtension(row: { slug: string; description: string }): boolean {
  const len = codePoints(row.description.trim())
  return SkillSlug.safeParse(row.slug).success && len > 0 && len <= MAX_SKILL_DESCRIPTION
}

async function renderPublished(
  env: Env,
  row: SkillWithUsersRow,
  attachments: SkillAttachmentRow[],
  copy: 'published' | 'working' = 'published'
): Promise<string> {
  const content =
    copy === 'working' ? await readSnapshot(env, row.id) : await readPublishedBody(env, row)
  const body = content ? renderBlocksToMarkdown(content.blocks) : ''
  // Agent-facing (no provenance comment); shared renderer keeps the shape
  // identical to the web SKILL.md download, bar the upstream clause.
  return renderSkillMd(
    {
      slug: row.slug,
      name: row.slug,
      description: describeWithUpstreams(row.description, attachments),
      triggerText: row.trigger_text,
      bodyMd: body
    },
    {}
  )
}

/**
 * Load an org-shared published skill's rendered SKILL.md markdown by
 * slug, or null if the slug is unknown / not org-shared+published.
 * Single-sourced read shared by get_skill and both resource surfaces
 * (mcp:// and skill://) so the visibility gate and rendering never drift
 * between them. Only the PUBLISHED copy is served: unpublished edits and
 * private drafts never surface here (an author tests those through
 * `loadSkillMarkdownForCaller`).
 */
export async function loadPublishedSkillMarkdown(env: Env, slug: string): Promise<string | null> {
  const row = await getSkillBySlug(env, slug)
  if (!row || row.status !== 'published' || row.visibility !== 'org') return null
  const attachments = (await listAttachmentsForSkills(env, [row.id])).get(row.id) ?? []
  return renderPublished(env, row, attachments)
}

/**
 * `get_skill` for a known caller: the published copy for everyone, plus —
 * for the skill's owner or an admin only — the WORKING copy, so a draft can
 * be tested before it is published:
 *   - a skill that is not live is served as its working copy (there is
 *     nothing else to serve);
 *   - a live skill serves the working copy only when `draft` is asked for.
 * Anyone else gets null for a skill that is not live, exactly as for a slug
 * that does not exist. Archived skills are never served.
 */
export async function loadSkillMarkdownForCaller(
  env: Env,
  slug: string,
  caller: { userId: string | undefined; role: string | undefined },
  opts: { draft?: boolean } = {}
): Promise<{ markdown: string; copy: 'published' | 'working' } | null> {
  const row = await getSkillBySlug(env, slug)
  if (!row || row.status === 'archived') return null
  const live = row.status === 'published' && row.visibility === 'org'
  const mayWrite = canWriteSkill(row, caller.userId ?? null, caller.role ?? '')
  const copy = live && !(opts.draft && mayWrite) ? 'published' : 'working'
  if (copy === 'working' && !mayWrite) return null
  const attachments = (await listAttachmentsForSkills(env, [row.id])).get(row.id) ?? []
  return { markdown: await renderPublished(env, row, attachments, copy), copy }
}

/**
 * Every org-shared published skill's SKILL.md, byte-identical to what
 * `loadPublishedSkillMarkdown` returns for each — one skills query and one
 * attachments query for the whole library, then one snapshot read per skill.
 */
export async function loadAllPublishedSkillMarkdown(
  env: Env
): Promise<Array<{ slug: string; markdown: string }>> {
  const rows = await listPublishedSkills(env)
  const attachments = await listAttachmentsForSkills(
    env,
    rows.map((r) => r.id)
  )
  return Promise.all(
    rows.map(async (row) => ({
      slug: row.slug,
      markdown: await renderPublished(env, row, attachments.get(row.id) ?? [])
    }))
  )
}
