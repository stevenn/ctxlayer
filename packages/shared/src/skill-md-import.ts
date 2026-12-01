/**
 * Read a SKILL.md file into the fields the "new skill" form needs. The
 * inverse of the worker's `renderSkillMd` as far as it can be: `name` and
 * `description` come from the YAML frontmatter, the rest is the body. (An
 * exported file's trigger hints sit at the top of the body and stay there.)
 * Tolerant by design — a file with no or malformed frontmatter is all body.
 */

import { parse } from 'yaml'
import { splitFrontmatter } from './frontmatter'

export interface ParsedSkillMd {
  /** Frontmatter `name`, if it is a string. Not validated as a slug. */
  name: string | null
  description: string | null
  /** First `# heading` in the body, if any — a better title than the name. */
  heading: string | null
  body: string
}

const EXPORT_COMMENT = /^<!-- Exported from ctxlayer\. -->[ \t]*\r?\n?/

export function parseSkillMd(text: string): ParsedSkillMd {
  const { raw, body: rest } = splitFrontmatter(text)
  let fm: unknown = null
  if (raw !== null) {
    try {
      fm = parse(raw)
    } catch {
      fm = null
    }
  }
  const field = (key: string): string | null => {
    if (!fm || typeof fm !== 'object' || Array.isArray(fm)) return null
    const v = (fm as Record<string, unknown>)[key]
    return typeof v === 'string' && v.trim() ? v.trim() : null
  }
  const body = rest.replace(EXPORT_COMMENT, '').replace(/^\s*\n/, '')
  const heading = /^#[ \t]+(.+?)[ \t]*$/m.exec(body)?.[1] ?? null
  return { name: field('name'), description: field('description'), heading, body }
}
