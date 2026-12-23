import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { Button, Text } from '@mantine/core'
import { ListPageShell } from '../components/list-page-shell'
import { NotificationText, notificationPath } from '../components/notification-text'
import { explain } from '../lib/explain'
import { markRead, refreshInbox, useInbox } from '../lib/inbox'
import { useBusyAction } from '../lib/use-busy'

/** Everything the caller was notified of (/app/inbox), newest first. */
export function InboxPage() {
  const inbox = useInbox()
  const [error, setError] = useState<string | null>(null)
  const { busy, run } = useBusyAction({ explain, setError })
  useEffect(() => void refreshInbox(), [])

  const newest = inbox?.items[0]?.id ?? 0
  return (
    <ListPageShell
      title="Inbox"
      action={
        !!inbox?.unread && (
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
        <Text fz="sm" c="dimmed" mb="md">
          Mentions, replies, comments on your pages, and pages shared with you.
        </Text>
      }
      error={error}
      loading={!inbox}
      empty={inbox?.items.length === 0 ? <Text c="dimmed">Nothing here yet.</Text> : null}
    >
      <ul className="inbox">
        {inbox?.items.map((n) => (
          <li key={n.id}>
            <Link to={notificationPath(n)}>
              <NotificationText of={n} />
            </Link>
          </li>
        ))}
      </ul>
    </ListPageShell>
  )
}
