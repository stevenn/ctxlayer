/** The caller's own notifications: list them, mark them as read, and dismiss them. */

import { Hono } from 'hono'
import {
  type Inbox,
  MarkNotificationsReadRequest,
  NotificationEmailRequest
} from '@ctxlayer/shared'
import { requireCsrf } from '../auth/csrf'
import { requireUser, type AuthedVariables } from '../auth/middleware'
import {
  deleteNotification,
  getEmailSetting,
  markNotificationRead,
  markNotificationsRead,
  markShareRead,
  setNotifyByEmail
} from '../db/queries/notifications'
import type { Env } from '../env'
import { sendsEmail } from '../notifications/email'
import { readInbox } from '../notifications/inbox'
import { parseJsonBody } from './respond'

export const notificationsRoute = new Hono<{ Bindings: Env; Variables: AuthedVariables }>()
notificationsRoute.use('*', requireUser)
notificationsRoute.use('*', requireCsrf)

notificationsRoute.get('/', async (c) => {
  const { userId } = c.get('user')
  const [inbox, setting] = await Promise.all([
    readInbox(c.env, userId),
    sendsEmail(c.env) ? getEmailSetting(c.env, userId) : null
  ])
  return c.json({
    ...inbox,
    email: setting?.on ?? null,
    emailTo: setting?.to ?? null
  } satisfies Inbox)
})

notificationsRoute.put('/email', async (c) => {
  const parsed = await parseJsonBody(c, NotificationEmailRequest)
  if (!parsed.ok) return parsed.res
  await setNotifyByEmail(c.env, c.get('user').userId, parsed.data.on)
  return c.body(null, 204)
})

// Those about comments are also marked when the comments are: see artifacts/comments.ts.
notificationsRoute.put('/read', async (c) => {
  const parsed = await parseJsonBody(c, MarkNotificationsReadRequest)
  if (!parsed.ok) return parsed.res
  const { userId } = c.get('user')
  if ('id' in parsed.data) await markNotificationRead(c.env, userId, parsed.data.id)
  else if ('upTo' in parsed.data) await markNotificationsRead(c.env, userId, parsed.data.upTo)
  else await markShareRead(c.env, parsed.data.openedArtifact, userId)
  return c.body(null, 204)
})

notificationsRoute.delete('/:id{[0-9]+}', async (c) => {
  await deleteNotification(c.env, c.get('user').userId, Number(c.req.param('id')))
  return c.body(null, 204)
})
