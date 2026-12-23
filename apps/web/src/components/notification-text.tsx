import { NOTIFICATION_PHRASES, type AppNotification } from '@ctxlayer/shared'
import { personLabel } from '../lib/person'
import { relativeTime } from '../lib/time'

/** Who did what, where and when. Names and titles are other people's text. */
export function NotificationText({ of: n }: { of: AppNotification }) {
  return (
    <span className="notification-text">
      <span>
        <b>{n.actor ? personLabel(n.actor) : 'A former member'}</b> {NOTIFICATION_PHRASES[n.kind]}{' '}
        <b>{n.title}</b>
      </span>
      <span className="notification-time">
        {!n.read && <span className="notification-dot" role="img" aria-label="Unread" />}
        {relativeTime(n.createdAt)}
      </span>
    </span>
  )
}
