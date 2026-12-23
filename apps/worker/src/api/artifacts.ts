/**
 * Artifacts REST surface: list, read, share, transfer, versions, revert, delete,
 * and the signed URL the viewer page loads. No route adds a page or changes its
 * title, description or tags: those come from the publishing agent only. Gates live in
 * artifacts/artifact-access.ts. The HTML itself is never served from here: it
 * is untrusted script and this is the app host (see artifacts/view-route.ts).
 * Comments and shared data are in artifact-comments.ts and artifact-data.ts, behind
 * the same middleware.
 */

import { Hono } from 'hono'
import {
  RestoreRequest,
  SetArtifactGrantRequest,
  TransferArtifactRequest,
  UpdateArtifactRequest,
  type ArtifactDetail,
  type ArtifactGrant,
  type ArtifactRevisionSummary,
  type ArtifactSummary,
  type ArtifactViewUrl,
  type UserSummary
} from '@ctxlayer/shared'
import type { Env } from '../env'
import { requireUser, type AuthedVariables } from '../auth/middleware'
import { requireCsrf } from '../auth/csrf'
import { auditFromCtx } from '../audit/log'
import { atLeast } from '../artifacts/artifact-access'
import { listReadableArtifacts, type ReadableArtifact } from '../artifacts/artifact-lookup'
import { commentCounts } from '../artifacts/comments'
import { queueArtifactIndexing } from '../artifacts/search-index'
import { changeArtifactSharing } from '../artifacts/sharing'
import { signViewToken } from '../artifacts/view-token'
import type { CommentCounts } from '../db/queries/artifact-comments'
import {
  listArtifactGrants,
  transferArtifact,
  type GrantChange,
  type GranteeKind
} from '../db/queries/artifact-grants'
import {
  hasStoredArtifactRevision,
  listArtifactRevisions,
  parseArtifactTags,
  setCurrentArtifactRevision,
  softDeleteArtifact
} from '../db/queries/artifacts'
import { getTeamById } from '../db/queries/teams'
import { findById } from '../db/queries/users'
import { artifactHostUrl } from '../util/artifact-host'
import { artifactCommentsRoute } from './artifact-comments'
import { artifactDataRoute } from './artifact-data'
import { inApp, loadArtifact, type ArtifactCtx } from './artifact-request'
import { notFound, parseJsonBody } from './respond'

export const artifactsRoute = new Hono<{ Bindings: Env; Variables: AuthedVariables }>()
artifactsRoute.use('*', requireUser)
artifactsRoute.use('*', requireCsrf)
// Without an artifact host there is nowhere safe to serve a page from.
artifactsRoute.use('*', async (c, next) => {
  if (!artifactHostUrl(c.env)) return notFound(c)
  await next()
})
artifactsRoute.route('/', artifactCommentsRoute)
artifactsRoute.route('/', artifactDataRoute)

artifactsRoute.get('/', async (c) => {
  const { userId, role } = c.get('user')
  const rows = await listReadableArtifacts(c.env, userId, role)
  const countsOf = await commentCounts(c.env, userId, rows)
  return c.json(rows.map((row) => toSummary(row, countsOf(row.id))))
})

artifactsRoute.get('/:id', async (c) => {
  const row = await loadArtifact(c, 'view')
  if (row instanceof Response) return row
  const countsOf = await commentCounts(c.env, c.get('user').userId, [row])
  const body: ArtifactDetail = {
    ...toSummary(row, countsOf(row.id)),
    currentRevId: row.current_rev_id,
    publishedBy: person(row.published_by, row.published_by_email, row.published_by_name),
    byteSize: row.byte_size,
    data: row.level === 'owner' ? { open: !!row.data_open, any: !!row.has_data } : null
  }
  return c.json(body)
})

// Visibility only.
artifactsRoute.patch('/:id', async (c) => {
  const row = await loadArtifact(c, 'owner')
  if (row instanceof Response) return row
  const parsed = await parseJsonBody(c, UpdateArtifactRequest)
  if (!parsed.ok) return parsed.res
  const { visibility } = parsed.data
  await changeArtifactSharing(c.env, row, { visibility }, inApp(c))
  return c.body(null, 204)
})

artifactsRoute.get('/:id/grants', async (c) => {
  const row = await loadArtifact(c, 'owner')
  if (row instanceof Response) return row
  return c.json((await listArtifactGrants(c.env, row.id)) satisfies ArtifactGrant[])
})

artifactsRoute.put('/:id/grants/:kind/:granteeId', async (c) => {
  const row = await loadArtifact(c, 'owner')
  if (row instanceof Response) return row
  const grantee = granteeFrom(c)
  if (!grantee) return notFound(c)
  const parsed = await parseJsonBody(c, SetArtifactGrantRequest)
  if (!parsed.ok) return parsed.res
  if (grantee.kind === 'team') {
    if (!(await getTeamById(c.env, grantee.id))) return c.json({ error: 'team_not_found' }, 400)
  } else {
    if (grantee.id === row.created_by) return c.json({ error: 'already_owner' }, 400)
    if (!(await isActiveUser(c.env, grantee.id))) return c.json({ error: 'user_not_found' }, 400)
  }
  const grants: GrantChange[] = [{ ...grantee, level: parsed.data.level }]
  await changeArtifactSharing(c.env, row, { grants }, inApp(c))
  return c.body(null, 204)
})

artifactsRoute.delete('/:id/grants/:kind/:granteeId', async (c) => {
  const row = await loadArtifact(c, 'owner')
  if (row instanceof Response) return row
  const grantee = granteeFrom(c)
  if (!grantee) return notFound(c)
  const grants: GrantChange[] = [{ ...grantee, level: null }]
  await changeArtifactSharing(c.env, row, { grants }, inApp(c))
  return c.body(null, 204)
})

// In the app only. No tool does this, because the previous owner cannot undo it.
artifactsRoute.post('/:id/transfer', async (c) => {
  const row = await loadArtifact(c, 'owner')
  if (row instanceof Response) return row
  const parsed = await parseJsonBody(c, TransferArtifactRequest)
  if (!parsed.ok) return parsed.res
  const { userId: to } = parsed.data
  const from = row.created_by
  if (to === from) return c.json({ error: 'already_owner' }, 400)
  if (!(await isActiveUser(c.env, to))) return c.json({ error: 'user_not_found' }, 400)
  const done = await transferArtifact(c.env, row.id, { from, to, actorId: c.get('user').userId })
  if (!done) return c.json({ error: 'owner_changed' }, 409)
  await auditFromCtx(c, 'artifact.transfer', row.id, { from, to })
  return c.body(null, 204)
})

artifactsRoute.delete('/:id', async (c) => {
  const row = await loadArtifact(c, 'owner')
  if (row instanceof Response) return row
  await softDeleteArtifact(c.env, row.id)
  await queueArtifactIndexing(c.env, row.id)
  await auditFromCtx(c, 'artifact.delete', row.id)
  return c.body(null, 204)
})

// A readable artifact's signed page URL. `?rev=` opens an earlier version, for
// those who may edit only: a reader gets what is published now, not text the
// author has since removed.
artifactsRoute.get('/:id/view-url', async (c) => {
  const row = await loadArtifact(c, 'view')
  if (row instanceof Response) return row
  const revisionId = c.req.query('rev') ?? row.current_rev_id
  if (revisionId !== row.current_rev_id) {
    const allowed =
      atLeast(row.level, 'edit') && (await hasStoredArtifactRevision(c.env, row.id, revisionId))
    if (!allowed) return notFound(c)
  }
  const { token, exp } = await signViewToken(
    { artifactId: row.id, revisionId },
    c.env.SESSION_COOKIE_SECRET
  )
  const body: ArtifactViewUrl = {
    url: `${artifactHostUrl(c.env)}/_artifact/view/${token}`,
    revisionId,
    expiresAt: exp
  }
  c.header('cache-control', 'no-store')
  return c.json(body)
})

artifactsRoute.get('/:id/versions', async (c) => {
  const row = await loadArtifact(c, 'edit')
  if (row instanceof Response) return row
  const revisions = await listArtifactRevisions(c.env, row.id)
  const body: ArtifactRevisionSummary[] = revisions.map((r) => ({
    id: r.id,
    author: person(r.author_id, r.author_email, r.author_name),
    createdAt: r.created_at,
    byteSize: r.byte_size,
    contentHash: r.content_hash
  }))
  return c.json(body)
})

// Versions are immutable, so reverting moves the pointer; nothing is copied.
artifactsRoute.post('/:id/revert', async (c) => {
  const row = await loadArtifact(c, 'edit')
  if (row instanceof Response) return row
  const parsed = await parseJsonBody(c, RestoreRequest)
  if (!parsed.ok) return parsed.res
  const { revisionId } = parsed.data
  if (!(await hasStoredArtifactRevision(c.env, row.id, revisionId))) {
    return c.json({ error: 'revision_not_found' }, 404)
  }
  await setCurrentArtifactRevision(c.env, row.id, revisionId)
  await queueArtifactIndexing(c.env, row.id)
  await auditFromCtx(c, 'artifact.revert', row.id, { revisionId })
  return c.json({ revisionId })
})

// ----- helpers ------------------------------------------------------------

function granteeFrom(c: ArtifactCtx): { kind: GranteeKind; id: string } | null {
  const kind = c.req.param('kind')
  const id = c.req.param('granteeId')
  return id && (kind === 'user' || kind === 'team') ? { kind, id } : null
}

async function isActiveUser(env: Env, id: string): Promise<boolean> {
  return (await findById(env, id))?.status === 'active'
}

function toSummary(row: ReadableArtifact, comments: CommentCounts | null): ArtifactSummary {
  const isOwner = row.level === 'owner'
  return {
    id: row.id,
    slug: row.slug,
    title: row.title,
    description: row.description,
    visibility: row.visibility,
    tags: parseArtifactTags(row.tags_json),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    createdBy: person(row.created_by, row.created_by_email, row.created_by_name),
    level: row.level,
    grantCount: isOwner ? row.grant_count : null,
    comments,
    canWrite: isOwner
  }
}

function person(id: string | null, email: string | null, name: string | null): UserSummary | null {
  return id ? { id, email: email ?? '', name } : null
}
