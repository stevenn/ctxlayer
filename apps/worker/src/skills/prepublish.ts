/**
 * Checks run on the exact copy that is about to go live (or be filed for
 * review). An `error` blocks the publish; a `warning` is returned with it.
 *
 *   empty_body           error    nothing for an agent to follow
 *   not_native_loadable  warning  the MCP Skills extension can't serve it
 *                                 (non-standard slug); it stays reachable
 *                                 through list_skills / get_skill / prompts
 *   unknown_tool /
 *   unknown_upstream     warning  the reference linter's findings
 */

import type { DocContent, SkillPublishIssue } from '@ctxlayer/shared'
import type { Env } from '../env'
import { servableOverExtension } from '../mcp/skill-render'
import { renderBlocksToMarkdown } from '../rag/markdown'
import { lintSkillBody, type LintCaller } from './schema-linter'

export async function prepublishIssues(
  env: Env,
  row: { id: string; slug: string; description: string },
  content: DocContent | null,
  caller: LintCaller
): Promise<SkillPublishIssue[]> {
  const bodyMd = content ? renderBlocksToMarkdown(content.blocks) : ''
  if (bodyMd.trim() === '') {
    return [
      {
        code: 'empty_body',
        severity: 'error',
        message: 'The skill has no body yet. Write the steps an agent should follow, then publish.'
      }
    ]
  }

  const issues: SkillPublishIssue[] = []
  if (!servableOverExtension(row)) {
    issues.push({
      code: 'not_native_loadable',
      severity: 'warning',
      message:
        `Clients that load skills natively will not list this one (its slug "${row.slug}" or its ` +
        'description does not fit the Agent Skills rules). It stays available through list_skills, get_skill and the prompt list.'
    })
  }

  let findings: Awaited<ReturnType<typeof lintSkillBody>> = []
  try {
    findings = await lintSkillBody(env, row.id, bodyMd, caller)
  } catch (err) {
    console.error('skill linter failed (non-fatal):', err)
  }
  for (const f of findings) {
    if (f.kind === 'unknown_tool') {
      issues.push({
        code: 'unknown_tool',
        severity: 'warning',
        message: `\`${f.reference}\` is not a tool you can reach on ${f.upstreamSlug}.`
      })
    } else if (f.kind === 'unknown_upstream') {
      issues.push({
        code: 'unknown_upstream',
        severity: 'warning',
        message: `\`${f.reference}\`: no tool catalogue is cached for ${f.upstreamSlug} yet.`
      })
    }
  }
  return issues
}
