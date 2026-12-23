/**
 * Artifacts REST surface: list, read, share, versions, revert, delete, and the
 * signed URL the viewer page loads. No route adds a page or changes its title,
 * description or tags: those come from the publishing agent only. Gates live in
 * artifacts/artifact-access.ts. The HTML itself is never served from here: it
 * is untrusted script and this is the app host (see artifacts/view-route.ts).
 */

import { Hono, type Context } from 'hono'
import {
  RestoreRequest,
  UpdateArtifactRequest,
  type ArtifactDetail,
  type ArtifactRevisionSummary,
  type ArtifactSummary,
  type ArtifactViewUrl,
  type UserSummary
} from '@ctxlayer/shared'
import type { Env } from '../env'
import { requireUser, type AuthedVariables } from '../auth/middleware'
import { requireCsrf } from '../auth/csrf'
import { auditFromCtx } from '../audit/log'
import { canReadArtifact, canWriteArtifact } from '../artifacts/artifact-access'
import { queueArtifactIndexing } from '../artifacts/search-index'
import { signViewToken } from '../artifacts/view-token'
import {
  getArtifactById,
  hasStoredArtifactRevision,
  listArtifactRevisions,
  listArtifactsVisibleTo,
  parseArtifactTags,
  patchArtifact,
  setCurrentArtifactRevision,
  softDeleteArtifact,
  type ArtifactRow
} from '../db/queries/artifacts'
import { artifactHostUrl } from '../util/artifact-host'
import { notFound, parseJsonBody } from './respond'

type ArtifactCtx = Context<{ Bindings: Env; Variables: AuthedVariables }>

export const artifactsRoute = new Hono<{ Bindings: Env; Variables: AuthedVariables }>()
artifactsRoute.use('*', requireUser)
artifactsRoute.use('*', requireCsrf)
// Without an artifact host there is nowhere safe to serve a page from.
artifactsRoute.use('*', async (c, next) => {
  if (!artifactHostUrl(c.env)) return notFound(c)
  await next()
})

artifactsRoute.get('/', async (c) => {
  const { userId, role } = c.get('user')
  const rows = await listArtifactsVisibleTo(c.env, userId, role)
  return c.json(rows.map((row) => toSummary(row, userId, role)))
})

artifactsRoute.get('/:id', async (c) => {
  const row = await loadForRead(c)
  if (row instanceof Response) return row
  const { userId, role } = c.get('user')
  const body: ArtifactDetail = {
    ...toSummary(row, userId, role),
    currentRevId: row.current_rev_id,
    byteSize: row.byte_size
  }
  return c.json(body)
})

// Visibility only.
artifactsRoute.patch('/:id', async (c) => {
  const row = await loadForWrite(c)
  if (row instanceof Response) return row
  const parsed = await parseJsonBody(c, UpdateArtifactRequest)
  if (!parsed.ok) return parsed.res
  const { visibility } = parsed.data
  if (visibility !== row.visibility) {
    await patchArtifact(c.env, row.id, { visibility })
    await queueArtifactIndexing(c.env, row.id)
    const action = visibility === 'org' ? 'artifact.share' : 'artifact.unshare'
    await auditFromCtx(c, action, row.id, { via: 'app' })
  }
  return c.body(null, 204)
})

artifactsRoute.delete('/:id', async (c) => {
  const row = await loadForWrite(c)
  if (row instanceof Response) return row
  await softDeleteArtifact(c.env, row.id)
  await queueArtifactIndexing(c.env, row.id)
  await auditFromCtx(c, 'artifact.delete', row.id)
  return c.body(null, 204)
})

// A readable artifact's signed page URL. `?rev=` opens an earlier version, for
// those who may write only: a reader gets what is published now, not text the
// author has since removed.
artifactsRoute.get('/:id/view-url', async (c) => {
  const row = await loadForRead(c)
  if (row instanceof Response) return row
  const { userId, role } = c.get('user')
  const revisionId = c.req.query('rev') ?? row.current_rev_id
  if (revisionId !== row.current_rev_id) {
    const allowed =
      canWriteArtifact(row, userId, role) &&
      (await hasStoredArtifactRevision(c.env, row.id, revisionId))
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
  const row = await loadForWrite(c)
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
  const row = await loadForWrite(c)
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

/** The artifact, or the 404 that a missing and an unreadable one share. */
async function loadForRead(c: ArtifactCtx): Promise<ArtifactRow | Response> {
  const { userId, role } = c.get('user')
  const row = await getArtifactById(c.env, c.req.param('id') ?? '')
  return row && canReadArtifact(row, userId, role) ? row : notFound(c)
}

/** As above, plus 403 when the caller may read it but not change it. */
async function loadForWrite(c: ArtifactCtx): Promise<ArtifactRow | Response> {
  const row = await loadForRead(c)
  if (row instanceof Response) return row
  const { userId, role } = c.get('user')
  return canWriteArtifact(row, userId, role) ? row : c.json({ error: 'forbidden' }, 403)
}

function toSummary(row: ArtifactRow, userId: string, role: string): ArtifactSummary {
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
    canWrite: canWriteArtifact(row, userId, role)
  }
}

function person(id: string | null, email: string | null, name: string | null): UserSummary | null {
  return id ? { id, email: email ?? '', name } : null
}
