/**
 * Cheap, warning-only linter for skill bodies. Runs server-side on
 * skill create/save (REST + the MCP `save_draft_skill` path) over the
 * rendered markdown of the saved snapshot, and again before publish.
 *
 * Goal: catch obvious "this skill references a tool that doesn't
 * exist" mistakes. Not a contract — findings are warnings, never block
 * save. Operators can intentionally reference not-yet-cached tools (just
 * refreshed, etc.) and we don't want to frustrate them.
 *
 * Scope: only checks `<slug>__<tool>` mangled references where `<slug>`
 * is an upstream the skill is attached to OR one the caller can see. This
 * avoids false positives on unrelated text like `process__id` (which
 * happens to share the shape but isn't a tool reference).
 *
 * The caller's view is gated the same two ways as every agent-facing
 * upstream read — visibility, then per-tool ACL — because the findings
 * distinguish "tool exists" from "tool doesn't": without the gate, saving a
 * body full of guesses would be a read oracle for upstreams and tools an
 * admin never granted. For a non-admin caller that gate also covers
 * ATTACHED upstreams (an admin can attach a user's skill to an upstream the
 * user can't see). Attachments alone are used only when no caller is given
 * or the caller is an admin.
 *
 * Findings (all warning-only, never block save):
 *   - `unknown_upstream` — slug is in scope but has no cached catalogue.
 *   - `unknown_tool` — slug matches but the tool isn't in the cache
 *     (typo / stale catalogue / not granted to the caller).
 *   - `mangled_reference` — a VALID `<slug>__<tool>` ref. Discouraged:
 *     it bakes this install's slug into the body, so the skill breaks
 *     if the upstream is re-registered under a different slug or reused
 *     on another install. `toolName` carries the NATIVE name the body
 *     should use instead. The drafter prompt (v3+) emits native names;
 *     this flags pre-v3 / hand-authored bodies for migration.
 */

import type { Env } from '../env'
import { collapseSlugPrefix, extractMangledRefs, isToolAllowed } from '@ctxlayer/shared'
import { listAttachmentsForSkill } from '../db/queries/skill-attachments'
import { listCachedTools } from '../db/queries/upstream-tools'
import { listUpstreamsVisibleToUserBySlugs } from '../db/queries/upstreams'
import {
  accessKey,
  indexToolAccess,
  listToolAccessForUpstream,
  resolveUserPrincipals
} from '../db/queries/tool-access'
import { renderBlocksToMarkdown } from '../rag/markdown'

export interface LintFinding {
  kind: 'unknown_upstream' | 'unknown_tool' | 'mangled_reference'
  reference: string
  upstreamSlug: string | null
  toolName: string | null
}

export interface LintCaller {
  userId: string
  role: string
}

/**
 * `bodyOrBlocks` accepts either pre-rendered markdown or the raw
 * BlockNote blocks (we'll render). Saves the caller a round-trip
 * when they already have the markdown.
 */
export async function lintSkillBody(
  env: Env,
  skillId: string,
  bodyOrBlocks: string | { blocks: unknown[] },
  caller?: LintCaller
): Promise<LintFinding[]> {
  const text =
    typeof bodyOrBlocks === 'string' ? bodyOrBlocks : renderBlocksToMarkdown(bodyOrBlocks.blocks)

  // `extractMangledRefs` owns the `<slug>__<tool>` regex + first-seen
  // dedup, shared with the upstream-dependency calculator so the pattern
  // can't drift. It's intentionally loose; we narrow to in-scope slugs.
  const refs = extractMangledRefs(text)
  if (refs.length === 0) return []

  const toolsBySlug = await callableToolsInScope(
    env,
    skillId,
    [...new Set(refs.map((r) => r.slug))],
    caller
  )

  const out: LintFinding[] = []
  for (const { slug, toolName } of refs) {
    const ref = `${slug}__${toolName}`
    // Only flag references whose slug is in scope — otherwise the regex
    // is too loose.
    const tools = toolsBySlug.get(slug)
    if (tools === undefined) continue
    if (tools === null) {
      out.push({
        kind: 'unknown_upstream',
        reference: ref,
        upstreamSlug: slug,
        toolName: null
      })
      continue
    }
    // Match the post-collapse name (what mangleToolName produces).
    // Strip the `_~_` escape so `foo_~_bar` reads as `foo__bar` when
    // comparing against raw upstream tool names.
    const candidate = toolName.replaceAll('_~_', '__')
    const nativeName = tools.get(candidate)
    if (nativeName === undefined) {
      out.push({
        kind: 'unknown_tool',
        reference: ref,
        upstreamSlug: slug,
        toolName: candidate
      })
      continue
    }
    // Valid mangled reference — discouraged. Surface the NATIVE name the
    // body should switch to (portable across re-registration / installs).
    out.push({
      kind: 'mangled_reference',
      reference: ref,
      upstreamSlug: slug,
      toolName: nativeName
    })
  }
  return out
}

/**
 * For each referenced slug that is in scope: its callable-name → native-name
 * map, or null when the upstream has no cached catalogue. A slug that is out
 * of scope (unknown, or not granted to the caller) is absent from the map,
 * so the two are indistinguishable to the caller.
 *
 * Keyed by the POST-COLLAPSE name — that's what the agent-callable mangled
 * form (mangleToolName) puts after the `${slug}__` prefix — so
 * `notion__notion-search` won't pass (only `notion__search` is registered
 * with the MCP server); the raw value is the native name a portable body
 * should use, surfaced via `mangled_reference`.
 */
async function callableToolsInScope(
  env: Env,
  skillId: string,
  slugs: string[],
  caller: LintCaller | undefined
): Promise<Map<string, Map<string, string> | null>> {
  const attachments = await listAttachmentsForSkill(env, skillId)
  const attached = new Map<string, string>()
  for (const a of attachments) attached.set(a.upstream_slug, a.upstream_id)

  // slug → { upstream id, whether the per-tool ACL applies }.
  const scope = new Map<string, { id: string; gated: boolean }>()
  if (!caller || caller.role === 'admin') {
    for (const slug of slugs) {
      const id = attached.get(slug)
      if (id) scope.set(slug, { id, gated: false })
    }
  }
  if (caller) {
    const visible = await listUpstreamsVisibleToUserBySlugs(env, caller.userId, slugs)
    for (const u of visible) {
      if (!scope.has(u.slug)) scope.set(u.slug, { id: u.id, gated: caller.role !== 'admin' })
    }
  }
  if (scope.size === 0) return new Map()

  const principals = [...scope.values()].some((s) => s.gated)
    ? await resolveUserPrincipals(env, caller!.userId)
    : null

  const out = new Map<string, Map<string, string> | null>()
  await Promise.all(
    [...scope].map(async ([slug, { id, gated }]) => {
      const rows = await listCachedTools(env, id)
      if (rows.length === 0) {
        out.set(slug, null)
        return
      }
      const acl = gated && principals ? indexToolAccess(await listToolAccessForUpstream(env, id)) : null
      const byCallable = new Map<string, string>()
      for (const r of rows) {
        if (acl && !isToolAllowed(acl.get(accessKey(id, r.tool_name)), principals!)) continue
        byCallable.set(collapseSlugPrefix(slug, r.tool_name), r.tool_name)
      }
      out.set(slug, byCallable)
    })
  )
  return out
}
