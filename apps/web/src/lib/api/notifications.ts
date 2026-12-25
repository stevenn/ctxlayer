import { Inbox, type MarkNotificationsReadRequest } from '@ctxlayer/shared'
import { request } from './core'

export function fetchInbox(signal?: AbortSignal): Promise<Inbox> {
  return request('/api/notifications', (b) => Inbox.parse(b), { signal })
}

export function markNotificationsRead(what: MarkNotificationsReadRequest): Promise<void> {
  return request('/api/notifications/read', () => undefined, {
    method: 'PUT',
    body: JSON.stringify(what)
  })
}

export function deleteNotification(id: number): Promise<void> {
  return request(`/api/notifications/${id}`, () => undefined, { method: 'DELETE' })
}

export function setNotificationEmail(on: boolean): Promise<void> {
  return request('/api/notifications/email', () => undefined, {
    method: 'PUT',
    body: JSON.stringify({ on })
  })
}
