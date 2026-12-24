import { z } from 'zod'
import { artifactPath } from './artifact-types'
import { UserSummary } from './docs-types'

// Notifications (docs/plan/R-notifications.md).

export const NotificationKind = z.enum(['mention', 'reply', 'comment', 'share'])
export type NotificationKind = z.infer<typeof NotificationKind>

export const AppNotification = z.object({
  // Also the order: a higher one is newer.
  id: z.number(),
  kind: NotificationKind,
  artifactId: z.string(),
  title: z.string(),
  // The comment thread it is about. Null when a page was shared.
  threadId: z.string().nullable(),
  // Who did it. Null once their account is deleted.
  actor: UserSummary.nullable(),
  createdAt: z.number(),
  read: z.boolean()
})
export type AppNotification = z.infer<typeof AppNotification>

/** Between who did it and the title of the page. */
export const NOTIFICATION_PHRASES: Record<NotificationKind, string> = {
  mention: 'mentioned you on',
  reply: 'replied in a thread on',
  comment: 'commented on your page',
  share: 'shared a page with you:'
}

/** On an artifact's address: the comment thread to open. */
export const THREAD_PARAM = 'thread'

export const notificationPath = (n: Pick<AppNotification, 'artifactId' | 'threadId'>): string =>
  artifactPath(n.artifactId) + (n.threadId ? `?${THREAD_PARAM}=${n.threadId}` : '')

/** The page with all of them, which is also where the emails link to. */
export const NOTIFICATIONS_PATH = '/app/notifications'

/** GET /api/notifications. */
export const Inbox = z.object({
  unread: z.number(),
  // Newest first.
  items: z.array(AppNotification),
  // Whether they also get email about it. Null where ctxlayer sends none.
  email: z.boolean().nullable(),
  // The address that email goes to.
  emailTo: z.string().nullable()
})
export type Inbox = z.infer<typeof Inbox>

/** One of them, everything up to one, or that a page was shared, now that it was opened. */
export const MarkNotificationsReadRequest = z.union([
  z.strictObject({ id: z.number().int().min(0) }),
  z.strictObject({ upTo: z.number().int().min(0) }),
  z.strictObject({ openedArtifact: z.string().min(1) })
])
export type MarkNotificationsReadRequest = z.infer<typeof MarkNotificationsReadRequest>

/** PUT /api/notifications/email. */
export const NotificationEmailRequest = z.strictObject({ on: z.boolean() })
export type NotificationEmailRequest = z.infer<typeof NotificationEmailRequest>
