import { MantineProvider } from '@mantine/core'
import type { AppNotification, Inbox } from '@ctxlayer/shared'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({
  deleteNotification: vi.fn(),
  fetchInbox: vi.fn(),
  markNotificationsRead: vi.fn(),
  setNotificationEmail: vi.fn()
}))
vi.mock('../lib/api', () => api)

import { resetInbox } from '../lib/inbox'
import { NotificationsPage } from '../routes/notifications'
import { NotificationBell } from './notification-bell'

const note = (id: number, more: Partial<AppNotification> = {}): AppNotification => ({
  id,
  kind: 'mention',
  artifactId: 'a1',
  title: `Page ${id}`,
  threadId: 't1',
  actor: { id: 'u2', email: 'ben@example.com', name: 'Ben' },
  createdAt: 1,
  read: false,
  ...more
})
const has = (...items: AppNotification[]) =>
  api.fetchInbox.mockResolvedValue({
    unread: items.filter((n) => !n.read).length,
    items,
    email: null,
    emailTo: null
  } satisfies Inbox)
const show = (page = <NotificationBell />) =>
  render(
    <MantineProvider env="test">
      <MemoryRouter>{page}</MemoryRouter>
    </MantineProvider>
  )
/** What happens on returning to the tab. */
const comeBack = () =>
  act(async () => {
    document.dispatchEvent(new Event('visibilitychange'))
  })

beforeEach(() => {
  vi.clearAllMocks()
  resetInbox()
  api.markNotificationsRead.mockResolvedValue(undefined)
  api.deleteNotification.mockResolvedValue(undefined)
})

it('counts what is unread and links to each thread', async () => {
  has(note(3), note(2, { kind: 'share', threadId: null }), note(1, { read: true }))
  show()
  fireEvent.click(await screen.findByRole('button', { name: 'Notifications, 2 unread' }))
  const mention = await screen.findByRole('menuitem', { name: /Ben mentioned you on Page 3/ })
  expect(mention.getAttribute('href')).toBe('/a/a1?thread=t1')
  const share = screen.getByRole('menuitem', { name: /Ben shared a page with you: Page 2/ })
  expect(share.getAttribute('href')).toBe('/a/a1')
  fireEvent.click(screen.getByRole('menuitem', { name: 'Mark all as read' }))
  expect(api.markNotificationsRead).toHaveBeenCalledWith({ upTo: 3 })
})

it('shows a pop-up for what is new, not for what was waiting', async () => {
  has(note(1))
  show()
  await screen.findByRole('button', { name: 'Notifications, 1 unread' })
  expect(screen.getByRole('status')).toBeEmptyDOMElement()
  await comeBack()
  expect(screen.getByRole('status')).toBeEmptyDOMElement()
  has(note(3), note(2), note(1))
  await comeBack()
  expect(screen.getByRole('status')).toHaveTextContent('Ben mentioned you on Page 3')
  expect(screen.getByRole('status')).toHaveTextContent('and 1 more')
  fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
  expect(screen.getByRole('status')).toBeEmptyDOMElement()
})

it('shows one for the first notification ever', async () => {
  has()
  show()
  await act(async () => {})
  has(note(1))
  await comeBack()
  expect(screen.getByRole('status')).toHaveTextContent('Page 1')
})

it('keeps what it had when loading fails', async () => {
  has(note(1))
  show()
  await screen.findByRole('button', { name: 'Notifications, 1 unread' })
  api.fetchInbox.mockRejectedValue(new Error('offline'))
  await comeBack()
  screen.getByRole('button', { name: 'Notifications, 1 unread' })
})

it('lists what is unread on the page, and everything when asked', async () => {
  has(note(2, { kind: 'reply', actor: null }), note(1, { kind: 'comment', read: true }))
  show(<NotificationsPage />)
  await screen.findByRole('link', { name: /A former member replied in a thread on Page 2/ })
  expect(screen.queryByRole('link', { name: /Page 1/ })).toBeNull()
  fireEvent.click(screen.getByRole('radio', { name: 'All' }))
  screen.getByRole('link', { name: /Ben commented on your page Page 1/ })
  has(note(2, { read: true }))
  fireEvent.click(screen.getByRole('button', { name: 'Mark all as read' }))
  await vi.waitFor(() =>
    expect(screen.queryByRole('button', { name: 'Mark all as read' })).toBeNull()
  )
})

it('marks one as read, which takes it out of what is unread', async () => {
  has(note(2), note(1))
  show(<NotificationsPage />)
  has(note(2), note(1, { read: true }))
  fireEvent.click(await screen.findByRole('button', { name: 'Mark as read: Page 1' }))
  expect(api.markNotificationsRead).toHaveBeenCalledWith({ id: 1 })
  await vi.waitFor(() =>
    expect(screen.queryByRole('button', { name: 'Mark as read: Page 1' })).toBeNull()
  )
  expect(screen.queryByRole('link', { name: /Page 1/ })).toBeNull()
  screen.getByRole('link', { name: /Page 2/ })
})

it('dismisses one, read or not', async () => {
  has(note(2), note(1, { read: true }))
  show(<NotificationsPage />)
  await screen.findByRole('link', { name: /Page 2/ })
  fireEvent.click(screen.getByRole('radio', { name: 'All' }))
  has(note(2))
  fireEvent.click(screen.getByRole('button', { name: 'Dismiss: Page 1' }))
  expect(api.deleteNotification).toHaveBeenCalledWith(1)
  await vi.waitFor(() => expect(screen.queryByRole('link', { name: /Page 1/ })).toBeNull())
  has()
  fireEvent.click(screen.getByRole('button', { name: 'Dismiss: Page 2' }))
  expect(api.deleteNotification).toHaveBeenCalledWith(2)
  await screen.findByText('Nothing here yet')
})

it('has a switch for email, where ctxlayer sends any', async () => {
  has()
  const page = show(<NotificationsPage />)
  await screen.findByText('Nothing here yet')
  expect(screen.queryByRole('switch')).toBeNull()
  page.unmount()
  api.fetchInbox.mockResolvedValue({
    unread: 0,
    items: [],
    email: true,
    emailTo: 'ann@example.com'
  } satisfies Inbox)
  api.setNotificationEmail.mockResolvedValue(undefined)
  show(<NotificationsPage />)
  fireEvent.click(await screen.findByRole('switch', { name: /Email me/ }))
  expect(api.setNotificationEmail).toHaveBeenCalledWith(false)
  expect(screen.getByText('Goes to ann@example.com')).toBeTruthy()
})
