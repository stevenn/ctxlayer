/**
 * Skill publishing REST surface, mounted beside api/skills.ts on
 * `/api/skills`: the lifecycle endpoint (publish / unpublish / archive /
 * restore / withdraw) and the admin review of publish requests. These are
 * the only routes that change what the org is served; the logic is in
 * skills/lifecycle.ts.
 */

import { Hono } from 'hono'
import {
  SkillLifecycleRequest,
  SkillReviewDecision,
  type SkillLifecycleResult,
  type SkillPublishBlocked,
  type SkillReviewDetail
} from '@ctxlayer/shared'
import type { Env } from '../env'
import { requireAdmin, requireUser, type AuthedVariables } from '../auth/middleware'
import { requireCsrf } from '../auth/csrf'
import { getSkillById } from '../db/queries/skills'
import { readPending, readPublishedBody } from '../storage/skills-r2'
import { renderBlocksToMarkdown } from '../rag/markdown'
import { applyLifecycleAction, decideReview } from '../skills/lifecycle'
import { notFound, parseJsonBody } from './respond'
import { loadForWrite } from './skills'

export const skillPublishingRoute = new Hono<{ Bindings: Env; Variables: AuthedVariables }>()
skillPublishingRoute.use('*', requireUser)
skillPublishingRoute.use('*', requireCsrf)

skillPublishingRoute.post('/:id/lifecycle', async (c) => {
  const gate = await loadForWrite(c, c.req.param('id'))
  if (gate instanceof Response) return gate
  const parsed = await parseJsonBody(c, SkillLifecycleRequest)
  if (!parsed.ok) return parsed.res
  const { userId, role } = c.get('user')
  const res = await applyLifecycleAction(c.env, gate, { userId, role }, parsed.data.action)
  if (res.kind === 'blocked') {
    const body: SkillPublishBlocked = { error: 'publish_blocked', issues: res.issues }
    return c.json(body, 422)
  }
  if (res.kind === 'conflict') return c.json({ error: 'conflict', reason: res.reason }, 409)
  const body: SkillLifecycleResult = { outcome: res.outcome, warnings: res.warnings }
  return c.json(body)
})

// What an admin is asked to approve: the candidate exactly as filed, next
// to the copy currently live.
skillPublishingRoute.get('/:id/review', requireAdmin, async (c) => {
  const row = await getSkillById(c.env, c.req.param('id'))
  if (!row || row.review_state !== 'pending') return notFound(c)
  const live = row.status === 'published' && row.visibility === 'org'
  const [candidate, published] = await Promise.all([
    readPending(c.env, row.id),
    live ? readPublishedBody(c.env, row) : Promise.resolve(null)
  ])
  const body: SkillReviewDetail = {
    title: row.title,
    description: row.description,
    triggerText: row.trigger_text,
    candidateMd: candidate ? renderBlocksToMarkdown(candidate.blocks) : '',
    publishedMd: live ? (published ? renderBlocksToMarkdown(published.blocks) : '') : null,
    requestedAt: row.review_requested_at,
    requestedBy: row.created_by
      ? { id: row.created_by, email: row.created_by_email ?? '', name: row.created_by_name }
      : null
  }
  return c.json(body)
})

skillPublishingRoute.post('/:id/review', requireAdmin, async (c) => {
  const row = await getSkillById(c.env, c.req.param('id'))
  if (!row) return notFound(c)
  const parsed = await parseJsonBody(c, SkillReviewDecision)
  if (!parsed.ok) return parsed.res
  const { userId, role } = c.get('user')
  const res = await decideReview(
    c.env,
    row,
    { userId, role },
    parsed.data.decision,
    parsed.data.note?.trim() ?? ''
  )
  if (res.kind === 'conflict') return c.json({ error: 'conflict', reason: res.reason }, 409)
  return new Response(null, { status: 204 })
})
