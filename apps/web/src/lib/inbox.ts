import { useEffect, useSyncExternalStore } from 'react'
import type { AppNotification, Inbox, MarkNotificationsReadRequest } from '@ctxlayer/shared'
import { deleteNotification, fetchInbox, markNotificationsRead, setNotificationEmail } from './api'

// One inbox for the window: the bell and the inbox page show the same one.

const REFRESH_MS = 60_000

let inbox: Inbox | null = null
let latestRequest = 0
const listeners = new Set<() => void>()

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

export const useInbox = (): Inbox | null => useSyncExternalStore(subscribe, () => inbox)

/** Best effort: when it fails, what was there stays. */
export async function refreshInbox(): Promise<void> {
  const request = ++latestRequest
  const loaded = await fetchInbox().catch(() => null)
  // Only the last one asked for: an earlier answer may be older.
  if (!loaded || request !== latestRequest) return
  inbox = loaded
  for (const listener of listeners) listener()
}

export async function markRead(what: MarkNotificationsReadRequest): Promise<void> {
  await markNotificationsRead(what)
  await refreshInbox()
}

export async function dismiss(id: number): Promise<void> {
  await deleteNotification(id)
  await refreshInbox()
}

export async function setEmail(on: boolean): Promise<void> {
  await setNotificationEmail(on)
  await refreshInbox()
}

/** Forget everything, such as on signing out. */
export function resetInbox(): void {
  latestRequest++
  inbox = null
}

/**
 * Keep the inbox up to date while the tab is in view, and at once on returning to it.
 * `onNew` gets what came in since the last look, newest first, but not what was
 * already waiting when the app opened.
 */
export function useInboxUpdates(onNew: (items: AppNotification[]) => void): void {
  useEffect(() => {
    let newest = inbox && newestId(inbox)
    const unsubscribe = subscribe(() => {
      if (!inbox) return
      const before = newest
      newest = Math.max(before ?? 0, newestId(inbox))
      if (before === null) return
      const added = inbox.items.filter((n) => n.id > before && !n.read)
      if (added.length > 0) onNew(added)
    })
    const refresh = () => {
      if (document.visibilityState === 'visible') void refreshInbox()
    }
    refresh()
    const timer = setInterval(refresh, REFRESH_MS)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      unsubscribe()
      clearInterval(timer)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [onNew])
}

const newestId = ({ items }: Inbox) => items[0]?.id ?? 0
