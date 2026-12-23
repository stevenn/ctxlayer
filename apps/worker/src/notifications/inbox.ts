/**
 * What someone sees in their inbox (docs/plan/R-notifications.md). Access is checked
 * here and not when a notification is made: who lost access to a page, or to its
 * comments, no longer sees what was about it.
 */

import type { AppNotification, Inbox } from '@ctxlayer/shared'
import { artifactLevel, atLeast } from '../artifacts/artifact-access'
import { listNotificationRows } from '../db/queries/notifications'
import type { Env } from '../env'

const SHOWN_MAX = 100

export async function readInbox(env: Env, userId: string): Promise<Inbox> {
  const items = (await listNotificationRows(env, userId))
    .filter((n) => atLeast(artifactLevel(n, userId), n.kind === 'share' ? 'view' : 'comment'))
    .map(
      (n): AppNotification => ({
        id: n.id,
        kind: n.kind,
        artifactId: n.artifact_id,
        title: n.title,
        threadId: n.thread_id,
        actor: n.actor_id
          ? { id: n.actor_id, email: n.actor_email ?? '', name: n.actor_name }
          : null,
        createdAt: n.created_at,
        read: n.read_at !== null
      })
    )
  return {
    unread: items.filter((n) => !n.read).length,
    // The rows come unread first, so none of those is left out for a read one.
    items: items.slice(0, SHOWN_MAX).sort((a, b) => b.id - a.id)
  }
}
