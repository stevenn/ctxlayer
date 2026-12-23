/** The caller's own inbox: read it, and mark things as read. */

import { Hono } from 'hono'
import { MarkNotificationsReadRequest } from '@ctxlayer/shared'
import { requireCsrf } from '../auth/csrf'
import { requireUser, type AuthedVariables } from '../auth/middleware'
import { markNotificationsRead, markShareRead } from '../db/queries/notifications'
import type { Env } from '../env'
import { readInbox } from '../notifications/inbox'
import { parseJsonBody } from './respond'

export const notificationsRoute = new Hono<{ Bindings: Env; Variables: AuthedVariables }>()
notificationsRoute.use('*', requireUser)
notificationsRoute.use('*', requireCsrf)

notificationsRoute.get('/', async (c) => c.json(await readInbox(c.env, c.get('user').userId)))

// Those about comments are also marked when the comments are: see artifacts/comments.ts.
notificationsRoute.put('/read', async (c) => {
  const parsed = await parseJsonBody(c, MarkNotificationsReadRequest)
  if (!parsed.ok) return parsed.res
  const { userId } = c.get('user')
  if ('upTo' in parsed.data) await markNotificationsRead(c.env, userId, parsed.data.upTo)
  else await markShareRead(c.env, parsed.data.openedArtifact, userId)
  return c.body(null, 204)
})
