/**
 * What the stateless lane does differently for a client that loads our
 * skills through the MCP Skills extension ("skills-capable").
 *
 * The lane cannot tell from the protocol revision alone: a 2026-07-28 client
 * may have the extension switched off or not implement it. So capability is
 * observed, not assumed — a client that calls `skills/list` is marked in the
 * hint ledger, per (user, client), and the mark lapses if it stops listing.
 * Every other client keeps the full hinting: guidance in the instructions,
 * the first-result hint, one prompt per skill.
 */

import type { Env } from '../../env'
import { isSkillsClient, noteSkillsClient, stampHints } from '../../db/queries/hint-ledger'
import { listAttachmentsForSkills } from '../../db/queries/skill-attachments'
import { getSkillBySlug, listPublishedSkills } from '../../db/queries/skills'
import { errMessage } from '../../util/errors'
import type { UpstreamUserContext } from '../catalogue-views'
import { servableOverExtension } from '../skill-render'

/**
 * The guidance context for a skills-capable client: skills the extension
 * serves are dropped, because the client's own skill list already carries
 * them with the upstream named in each description. Attached docs, and any
 * skill the extension cannot serve, are still named.
 */
export async function withoutNativeSkills(
  env: Env,
  ctx: UpstreamUserContext
): Promise<UpstreamUserContext> {
  const native = new Set(
    (await listPublishedSkills(env)).filter(servableOverExtension).map((r) => r.slug)
  )
  return {
    ...ctx,
    skillsByUpstream: new Map(
      [...ctx.skillsByUpstream].map(([id, skills]) => [
        id,
        skills.filter((s) => !native.has(s.slug))
      ])
    )
  }
}

type ClientKey = { userId: string; clientKey: string }
const nowSec = () => Math.floor(Date.now() / 1000)

/** Ledger read; a failure means "not known to be skills-capable" (full hints). */
export async function skillsClient(env: Env, userId: string, clientKey: string): Promise<boolean> {
  try {
    return await isSkillsClient(env, { userId, clientKey }, nowSec())
  } catch (err) {
    console.error(`[stateless] skills-client lookup failed: ${errMessage(err)}`)
    return false
  }
}

export async function noteSkillsClientSafely(env: Env, who: ClientKey): Promise<void> {
  try {
    await noteSkillsClient(env, who, nowSec())
  } catch (err) {
    console.error(`[stateless] skills-client mark failed: ${errMessage(err)}`)
  }
}

/**
 * The client just loaded `slug` through its own skill loader. Mark the
 * first-result hint as delivered for every upstream the skill is attached to
 * as a whole, so the next result from it does not point back at a playbook
 * already in context. Never fails the read.
 */
export async function skipHintsFor(env: Env, who: ClientKey, slug: string): Promise<void> {
  try {
    const skill = await getSkillBySlug(env, slug)
    if (!skill) return
    const attachments = (await listAttachmentsForSkills(env, [skill.id])).get(skill.id) ?? []
    const upstreamIds = [
      ...new Set(attachments.filter((a) => a.tool_name === '').map((a) => a.upstream_id))
    ]
    await stampHints(
      env,
      upstreamIds.map((upstreamId) => ({ ...who, upstreamId })),
      nowSec()
    )
  } catch (err) {
    console.error(`[stateless] ${slug}: hint suppression failed: ${errMessage(err)}`)
  }
}
