/**
 * Single source for SKILL.md rendering: YAML frontmatter (`name` +
 * `description`) followed by the optional trigger hints and the markdown
 * body. Two consumers share it so the shape never drifts:
 *   - the MCP `get_skill` / `skill://` surface (mcp/skill-render.ts) —
 *     agent-facing string, no provenance comment;
 *   - the web export endpoints (api/skills.ts) — an on-disk `SKILL.md`
 *     file, so a provenance comment + forced LF line endings.
 * Output with default opts is byte-identical to what the retired
 * `ctxlayer pull` CLI used to write.
 */

import type { SkillExportEntry } from '@ctxlayer/shared'

export interface RenderSkillMdOpts {
  /** Emit a `<!-- Exported from ctxlayer. -->` line after the frontmatter.
   *  On for file downloads; off for the agent-facing MCP surface. */
  provenance?: boolean
  /** Normalise to LF line endings — for on-disk SKILL.md files (Claude Code
   *  expects LF; Windows Git would otherwise smear CRLF on next checkout). */
  forceLf?: boolean
}

export function renderSkillMd(entry: SkillExportEntry, opts: RenderSkillMdOpts = {}): string {
  const fm =
    `---\n` + `name: ${entry.name}\n` + `description: ${yamlOneLine(entry.description)}\n` + `---\n`
  const provenance = opts.provenance ? `<!-- Exported from ctxlayer. -->\n` : ''
  const triggerPart = entry.triggerText.trim() ? `\n${entry.triggerText.trim()}\n` : ''
  const body = entry.bodyMd || '_empty skill_'
  const out = `${fm}${provenance}${triggerPart}\n${body}`
  return opts.forceLf ? out.replace(/\r\n/g, '\n') : out
}

/** YAML words a plain scalar would resolve to a non-string. */
const YAML_NON_STRING = /^(?:true|false|null|yes|no|on|off|~)$/i

function yamlOneLine(s: string): string {
  // Emit a plain scalar only when every YAML parser reads it back as the
  // same string; otherwise a JSON string, which is a valid double-quoted
  // YAML scalar. The MCP Skills extension publishes this frontmatter as
  // JSON and hosts compare it field by field against the file, so a value
  // that parses as a number, a boolean, a list or a comment would make the
  // skill unloadable.
  const plain =
    /^[A-Za-z][^:#\r\n"\\]*$/.test(s) && !/\s$/.test(s) && !YAML_NON_STRING.test(s)
  return plain ? s : JSON.stringify(s)
}
