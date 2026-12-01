/**
 * Assembles `SkillExportEntry`/`SkillExportResponse` — every published
 * skill (or a single one) with its body rendered to markdown. Consumed by
 * the web export endpoints (api/skills.ts): the bulk `.zip` download and
 * the per-skill `SKILL.md` download. Pair with `renderSkillMd` (skill-md.ts)
 * to turn an entry into the on-disk SKILL.md text.
 */

import type { SkillExportEntry, SkillExportResponse } from '@ctxlayer/shared'
import type { Env } from '../env'
import { listPublishedSkills } from '../db/queries/skills'
import { readPublishedBody, readSnapshot } from '../storage/skills-r2'
import { renderBlocksToMarkdown } from '../rag/markdown'

/** Minimal skill shape an export entry needs — satisfied by every row type
 *  that carries the identity + trigger columns (published rows, admin rows,
 *  the with-users row from getSkillById). */
export interface ExportableSkill {
  id: string
  slug: string
  description: string
  trigger_text: string
  published_at: number | null
}

/**
 * Render one skill row to an export entry. `copy` picks the body: the
 * published copy (the default — what the org is served) or the author's
 * working copy (only for a caller who may write the skill).
 */
export async function buildSkillExportEntry(
  env: Env,
  row: ExportableSkill,
  copy: 'published' | 'working' = 'published'
): Promise<SkillExportEntry> {
  const snapshot =
    copy === 'working' ? await readSnapshot(env, row.id) : await readPublishedBody(env, row)
  const bodyMd = snapshot ? renderBlocksToMarkdown(snapshot.blocks) : ''
  return {
    slug: row.slug,
    name: row.slug,
    description: row.description,
    triggerText: row.trigger_text,
    bodyMd
  }
}

export async function buildSkillExport(env: Env): Promise<SkillExportResponse> {
  const rows = await listPublishedSkills(env)
  const entries = await Promise.all(rows.map((row) => buildSkillExportEntry(env, row)))
  return { skills: entries }
}
