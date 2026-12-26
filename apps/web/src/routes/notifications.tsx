import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { ActionIcon, Button, SegmentedControl, Switch, Text, Tooltip } from '@mantine/core'
import { notificationPath, type AppNotification } from '@ctxlayer/shared'
import { ListPageShell } from '../components/list-page-shell'
import { PageState } from '../components/page-state'
import { NotificationText } from '../components/notification-text'
import { explain } from '../lib/explain'
import { dismiss, markRead, refreshInbox, setEmail, useInbox } from '../lib/inbox'
import { useBusyAction } from '../lib/use-busy'
import { CheckIcon, CloseIcon } from './artifacts/icons'

/** Everything the caller was notified of (/app/notifications), newest first. */
export function NotificationsPage() {
  const inbox = useInbox()
  const [error, setError] = useState<string | null>(null)
  const [show, setShow] = useState<'all' | 'unread'>('unread')
  const { busy, run } = useBusyAction({ explain, setError })
  useEffect(() => void refreshInbox(), [])

  const unread = inbox?.unread ?? 0
  const newest = inbox?.items[0]?.id ?? 0
  const shown = (inbox?.items ?? []).filter((n) => show === 'all' || !n.read)
  return (
    <div className="notifications">
      <ListPageShell
        title="Notifications"
        action={
          unread > 0 && (
            <Button
              size="xs"
              variant="default"
              disabled={busy}
              onClick={() => run(() => markRead({ upTo: newest }), 'Mark as read')}
            >
              Mark all as read
            </Button>
          )
        }
        description={
          <>
            <Text fz="sm" c="dimmed">
              Mentions, replies, comments on your pages, and pages shared with you.
            </Text>
            {inbox && (
              <div className="notifications-tools">
                <SegmentedControl
                  size="xs"
                  aria-label="Which notifications to show"
                  value={show}
                  onChange={(v) => setShow(v === 'unread' ? 'unread' : 'all')}
                  data={[
                    { value: 'unread', label: unread > 0 ? `Unread (${unread})` : 'Unread' },
                    { value: 'all', label: 'All' }
                  ]}
                />
                {typeof inbox.email === 'boolean' && (
                  <Switch
                    size="sm"
                    label="Email me what I have not read after 10 minutes"
                    description={inbox.emailTo && `Goes to ${inbox.emailTo}`}
                    checked={inbox.email}
                    disabled={busy}
                    onChange={(e) => {
                      const on = e.currentTarget.checked
                      void run(() => setEmail(on), 'Change')
                    }}
                  />
                )}
              </div>
            )}
          </>
        }
        error={error}
        loading={!inbox}
        empty={shown.length === 0 ? nothing(!!inbox?.items.length) : null}
      >
        {byDay(shown).map(({ day, items }) => (
          <section key={day} aria-label={day}>
            <h3 className="notifications-day">{day}</h3>
            <ul className="notifications-list">
              {items.map((n) => (
                <li key={n.id} className={n.read ? undefined : 'is-unread'}>
                  <Link to={notificationPath(n)}>
                    <NotificationText of={n} />
                  </Link>
                  {!n.read && (
                    <Tooltip label="Mark as read" withArrow>
                      <ActionIcon
                        variant="subtle"
                        color="gray"
                        size="lg"
                        aria-label={`Mark as read: ${n.title}`}
                        disabled={busy}
                        onClick={() => run(() => markRead({ id: n.id }), 'Mark as read')}
                      >
                        <CheckIcon />
                      </ActionIcon>
                    </Tooltip>
                  )}
                  <Tooltip label="Dismiss" withArrow>
                    <ActionIcon
                      variant="subtle"
                      color="gray"
                      size="lg"
                      aria-label={`Dismiss: ${n.title}`}
                      disabled={busy}
                      onClick={() => run(() => dismiss(n.id), 'Dismiss')}
                    >
                      <CloseIcon />
                    </ActionIcon>
                  </Tooltip>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </ListPageShell>
    </div>
  )
}

/** The empty state, as an element so the shell sees its `PageState`. */
function nothing(caughtUp: boolean) {
  return (
    <PageState
      mood={caughtUp ? 'happy' : 'empty'}
      title={caughtUp ? 'All caught up' : 'Nothing here yet'}
    >
      {caughtUp
        ? 'You have read everything.'
        : 'When someone mentions you, answers you or shares a page with you, it shows up here.'}
    </PageState>
  )
}

/** In the order they came in, under the day they are from. */
function byDay(items: AppNotification[]): { day: string; items: AppNotification[] }[] {
  const today = new Date().setHours(0, 0, 0, 0)
  const yesterday = new Date(today)
  yesterday.setDate(yesterday.getDate() - 1)
  const days = new Map<string, AppNotification[]>()
  for (const n of items) {
    const at = n.createdAt * 1000
    const day = at >= today ? 'Today' : at >= yesterday.getTime() ? 'Yesterday' : 'Earlier'
    days.set(day, [...(days.get(day) ?? []), n])
  }
  return [...days].map(([day, of]) => ({ day, items: of }))
}
