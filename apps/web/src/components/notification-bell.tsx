import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { Menu, Portal, Text, UnstyledButton } from '@mantine/core'
import { NOTIFICATIONS_PATH, notificationPath, type AppNotification } from '@ctxlayer/shared'
import { markRead, refreshInbox, useInbox, useInboxUpdates } from '../lib/inbox'
import { NotificationText } from './notification-text'

const SHOWN = 6
const POPUP_MS = 8000

/** The number of unread notifications, the latest of them, and a pop-up for new ones. */
export function NotificationBell() {
  const inbox = useInbox()
  const [popup, setPopup] = useState<AppNotification[]>([])
  useInboxUpdates(useCallback((items) => setPopup(items), []))
  useEffect(() => {
    if (popup.length === 0) return
    const timer = setTimeout(() => setPopup([]), POPUP_MS)
    return () => clearTimeout(timer)
  }, [popup])

  const unread = inbox?.unread ?? 0
  const items = inbox?.items ?? []
  const [latest] = popup
  return (
    <>
      {/* The overlay catches the click that closes the menu: clicks inside a hosted
          page never reach this document. */}
      <Menu
        position="bottom-end"
        width={360}
        radius="lg"
        shadow="md"
        withOverlay
        overlayProps={{ backgroundOpacity: 0 }}
        onOpen={() => {
          setPopup([])
          void refreshInbox()
        }}
      >
        <Menu.Target>
          <UnstyledButton
            className="notification-bell"
            aria-label={`Notifications${unread > 0 ? `, ${unread} unread` : ''}`}
          >
            <BellIcon />
            {unread > 0 && <span className="artifact-count">{unread > 99 ? '99+' : unread}</span>}
          </UnstyledButton>
        </Menu.Target>
        <Menu.Dropdown>
          {items.length === 0 && (
            <Text fz="sm" c="dimmed" px="sm" py="xs">
              {inbox ? 'Nothing here yet' : 'Loading…'}
            </Text>
          )}
          {items.slice(0, SHOWN).map((n) => (
            <Menu.Item key={n.id} component={Link} to={notificationPath(n)}>
              <NotificationText of={n} />
            </Menu.Item>
          ))}
          <Menu.Divider />
          {unread > 0 && items[0] && (
            <Menu.Item onClick={() => void markRead({ upTo: items[0]?.id ?? 0 }).catch(() => {})}>
              Mark all as read
            </Menu.Item>
          )}
          <Menu.Item component={Link} to={NOTIFICATIONS_PATH}>
            See all notifications
          </Menu.Item>
        </Menu.Dropdown>
      </Menu>
      <Portal>
        {/* Always there, so that a screen reader reads out what appears in it. */}
        <div role="status">
          {latest && (
            <div className="notification-popup">
              <Link to={notificationPath(latest)} onClick={() => setPopup([])}>
                <NotificationText of={latest} />
              </Link>
              {popup.length > 1 && (
                <Link to={NOTIFICATIONS_PATH} onClick={() => setPopup([])}>
                  and {popup.length - 1} more
                </Link>
              )}
              <UnstyledButton
                className="artifact-button"
                aria-label="Dismiss"
                onClick={() => setPopup([])}
              >
                ×
              </UnstyledButton>
            </div>
          )}
        </div>
      </Portal>
    </>
  )
}

function BellIcon() {
  return (
    <svg
      viewBox="0 0 20 20"
      width={18}
      height={18}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M10 3a4.5 4.5 0 0 0-4.5 4.5c0 4-1.5 5.5-1.5 5.5h12s-1.5-1.5-1.5-5.5A4.5 4.5 0 0 0 10 3ZM8.5 16a1.6 1.6 0 0 0 3 0" />
    </svg>
  )
}
