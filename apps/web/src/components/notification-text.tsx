import { Avatar } from '@mantine/core'
import { NOTIFICATION_PHRASES, type AppNotification, type NotificationKind } from '@ctxlayer/shared'
import { personLabel } from '../lib/person'
import { relativeTime } from '../lib/time'

/** Who did what, where and when. Names and titles are other people's text. */
export function NotificationText({ of: n }: { of: AppNotification }) {
  const who = n.actor ? personLabel(n.actor) : null
  return (
    <span className={`notification-text${n.read ? ' is-read' : ''}`}>
      <span className="notification-who" aria-hidden="true">
        <Avatar component="span" name={who ?? undefined} color="gray" size={34} radius="50%" />
        <span className="notification-kind">
          <KindIcon kind={n.kind} />
        </span>
      </span>
      <span className="notification-body">
        <span>
          <b>{who ?? 'A former member'}</b> {NOTIFICATION_PHRASES[n.kind]} <b>{n.title}</b>
        </span>
        <span className="notification-time">{relativeTime(n.createdAt)}</span>
      </span>
      {!n.read && <span className="notification-dot" role="img" aria-label="Unread" />}
    </span>
  )
}

const KIND_PATHS: Record<NotificationKind, string> = {
  mention: 'M13 10a3 3 0 1 1-6 0 3 3 0 0 1 6 0Zm0 0v1.2a2 2 0 0 0 4 0V10a7 7 0 1 0-3 5.8',
  reply: 'M8 5 3.5 9.5 8 14M4 9.5h8a4.5 4.5 0 0 1 4.5 4.5v1.5',
  comment: 'M4 4h12v9.5h-6L6.5 17v-3.5H4Z',
  share: 'M4 16 16 4M8 4h8v8'
}

function KindIcon({ kind }: { kind: NotificationKind }) {
  return (
    <svg
      viewBox="0 0 20 20"
      width={11}
      height={11}
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={KIND_PATHS[kind]} />
    </svg>
  )
}
