import { artifactPath, type AppNotification } from '@ctxlayer/shared'
import { personLabel } from '../lib/person'
import { relativeTime } from '../lib/time'

/** On an artifact's address: the comment thread to open. */
export const THREAD_PARAM = 'thread'

export const notificationPath = (n: AppNotification): string =>
  artifactPath(n.artifactId) + (n.threadId ? `?${THREAD_PARAM}=${n.threadId}` : '')

const WHAT: Record<AppNotification['kind'], string> = {
  mention: 'mentioned you on',
  reply: 'replied in a thread on',
  comment: 'commented on your page',
  share: 'shared a page with you:'
}

/** Who did what, where and when. Names and titles are other people's text. */
export function NotificationText({ of: n }: { of: AppNotification }) {
  return (
    <span className="notification-text">
      <span>
        <b>{n.actor ? personLabel(n.actor) : 'A former member'}</b> {WHAT[n.kind]} <b>{n.title}</b>
      </span>
      <span className="notification-time">
        {!n.read && <span className="notification-dot" role="img" aria-label="Unread" />}
        {relativeTime(n.createdAt)}
      </span>
    </span>
  )
}
