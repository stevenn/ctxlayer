/**
 * Comments on an artifact, mounted under /api/artifacts/:id/comments. Every route
 * needs the level 'comment' on the artifact at that moment; what a person may do
 * with one comment is decided in artifacts/comments.ts.
 */

import { Hono } from 'hono'
import {
  CreateArtifactCommentRequest,
  MarkArtifactCommentsReadRequest,
  ResolveArtifactThreadRequest,
  UpdateArtifactCommentRequest,
  type SavedArtifactComment
} from '@ctxlayer/shared'
import {
  addComment,
  canChangeComment,
  canDeleteComment,
  canResolveThread,
  changeComment,
  FULL_MESSAGE,
  markCommentsRead,
  readComments,
  removeComment,
  resolveThread,
  type Actor
} from '../artifacts/comments'
import type { AuthedVariables } from '../auth/middleware'
import { unseenMentions } from '../artifacts/mentions'
import { getArtifactComment, type ArtifactCommentRow } from '../db/queries/artifact-comments'
import type { Env } from '../env'
import { inApp, loadArtifact, type ArtifactCtx } from './artifact-request'
import { notFound, parseJsonBody } from './respond'

export const artifactCommentsRoute = new Hono<{ Bindings: Env; Variables: AuthedVariables }>()

// Before the routes with an id. Ids are random, so none is 'mentions'.
artifactCommentsRoute.get('/mentions', async (c) => {
  const { userId, role } = c.get('user')
  return c.json(await unseenMentions(c.env, userId, role))
})

artifactCommentsRoute.get('/:id/comments', async (c) => {
  const row = await loadArtifact(c, 'comment')
  if (row instanceof Response) return row
  return c.json(await readComments(c.env, row, actor(c, row)))
})

artifactCommentsRoute.post('/:id/comments', async (c) => {
  const row = await loadArtifact(c, 'comment')
  if (row instanceof Response) return row
  const parsed = await parseJsonBody(c, CreateArtifactCommentRequest)
  if (!parsed.ok) return parsed.res
  const added = await addComment(c.env, row.id, parsed.data, inApp(c))
  if ('error' in added) {
    return added.error === 'full'
      ? c.json({ error: 'too_many_comments', message: FULL_MESSAGE }, 400)
      : c.json({ error: 'thread_not_found', message: 'This thread no longer exists.' }, 400)
  }
  return c.json(added, 201)
})

// The caller has seen everything up to `seq`.
artifactCommentsRoute.put('/:id/comments/read', async (c) => {
  const row = await loadArtifact(c, 'comment')
  if (row instanceof Response) return row
  const parsed = await parseJsonBody(c, MarkArtifactCommentsReadRequest)
  if (!parsed.ok) return parsed.res
  await markCommentsRead(c.env, row.id, c.get('user').userId, parsed.data.seq)
  return c.body(null, 204)
})

artifactCommentsRoute.patch('/:id/comments/:commentId', async (c) => {
  const found = await loadComment(c, canChangeComment)
  if (found instanceof Response) return found
  const parsed = await parseJsonBody(c, UpdateArtifactCommentRequest)
  if (!parsed.ok) return parsed.res
  const { artifactId, comment } = found
  const by = { id: comment.id, artifactId, authorId: c.get('user').userId }
  const cannotRead = await changeComment(c.env, by, parsed.data)
  return c.json({ cannotRead } satisfies SavedArtifactComment)
})

artifactCommentsRoute.delete('/:id/comments/:commentId', async (c) => {
  const found = await loadComment(c, canDeleteComment)
  if (found instanceof Response) return found
  await removeComment(c.env, found.artifactId, found.comment, inApp(c))
  return c.body(null, 204)
})

artifactCommentsRoute.put('/:id/comments/:commentId/resolved', async (c) => {
  const found = await loadComment(c, canResolveThread)
  if (found instanceof Response) return found
  const parsed = await parseJsonBody(c, ResolveArtifactThreadRequest)
  if (!parsed.ok) return parsed.res
  await resolveThread(c.env, found.artifactId, found.comment.id, parsed.data.resolved, inApp(c))
  return c.body(null, 204)
})

const actor = (c: ArtifactCtx, row: { level: Actor['level'] }): Actor => ({
  userId: c.get('user').userId,
  level: row.level
})

/** The comment, when the caller may do this with it. */
async function loadComment(
  c: ArtifactCtx,
  allowed: (comment: ArtifactCommentRow, actor: Actor) => boolean
): Promise<{ artifactId: string; comment: ArtifactCommentRow } | Response> {
  const row = await loadArtifact(c, 'comment')
  if (row instanceof Response) return row
  const comment = await getArtifactComment(c.env, row.id, c.req.param('commentId') ?? '')
  if (!comment) return notFound(c)
  if (!allowed(comment, actor(c, row))) return c.json({ error: 'forbidden' }, 403)
  return { artifactId: row.id, comment }
}
