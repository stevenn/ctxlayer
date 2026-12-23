/**
 * What someone sees in their inbox (docs/plan/R-notifications.md). Access is checked
 * here and not when a notification is made: who lost access to a page, or to its
 * comments, no longer sees what was about it, and gets no email about it either.
 */

import type { AppNotification, Inbox } from '@ctxlayer/shared'
import { artifactLevel, atLeast } from '../artifacts/artifact-access'
import { listNotificationRows } from '../db/queries/notifications'
import type { Env } from '../env'

const SHOWN_MAX = 100

/** Unread ones first, then newest first. */
export async function visibleNotifications(
  env: Env,
  userId: string
): Promise<(AppNotification & { emailedAt: number | null })[]> {
  return (await listNotificationRows(env, userId))
    .filter((n) => atLeast(artifactLevel(n, userId), n.kind === 'share' ? 'view' : 'comment'))
    .map((n) => ({
      id: n.id,
      kind: n.kind,
      artifactId: n.artifact_id,
      title: n.title,
      threadId: n.thread_id,
      actor: n.actor_id ? { id: n.actor_id, email: n.actor_email ?? '', name: n.actor_name } : null,
      createdAt: n.created_at,
      read: n.read_at !== null,
      emailedAt: n.emailed_at
    }))
}

export async function readInbox(
  env: Env,
  userId: string
): Promise<Omit<Inbox, 'email' | 'emailTo'>> {
  const items = await visibleNotifications(env, userId)
  return {
    unread: items.filter((n) => !n.read).length,
    // Unread ones come first, so none of those is left out for a read one.
    items: items
      .slice(0, SHOWN_MAX)
      .sort((a, b) => b.id - a.id)
      .map(({ emailedAt: _, ...n }) => n)
  }
}
