import { z } from 'zod'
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

/** GET /api/notifications. */
export const Inbox = z.object({
  unread: z.number(),
  // Newest first.
  items: z.array(AppNotification)
})
export type Inbox = z.infer<typeof Inbox>

/** Everything up to one of them, or that a page was shared, now that it was opened. */
export const MarkNotificationsReadRequest = z.union([
  z.strictObject({ upTo: z.number().int().min(0) }),
  z.strictObject({ openedArtifact: z.string().min(1) })
])
export type MarkNotificationsReadRequest = z.infer<typeof MarkNotificationsReadRequest>
