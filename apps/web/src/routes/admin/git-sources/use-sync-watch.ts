import { useCallback, useEffect, useRef, useState } from 'react'
import type { AdminGitSourceRow } from '@ctxlayer/shared'

const POLL_MS = 3_000
// A first sync of a large repo takes minutes; past this, stop asking.
const GIVE_UP_MS = 5 * 60_000

interface WatchOptions {
  load: (signal: AbortSignal) => Promise<AdminGitSourceRow>
  onFinished: (row: AdminGitSourceRow) => void
  onGiveUp: () => void
}

/**
 * Follows a queued sync until it has finished. A sync runs in the background
 * and only shows by a new `lastSyncedAt`, so `start` takes the value from
 * before it was queued.
 */
export function useSyncWatch(options: WatchOptions) {
  const [watch, setWatch] = useState<{ before: number | null } | null>(null)
  const latest = useRef(options)
  latest.current = options

  useEffect(() => {
    if (!watch) return
    const ctrl = new AbortController()
    const startedAt = Date.now()
    let timer: number | undefined
    const poll = async () => {
      // A failed request says nothing about the sync: just ask again.
      const row = await latest.current.load(ctrl.signal).catch(() => null)
      if (ctrl.signal.aborted) return
      if (row && row.lastSyncedAt !== watch.before) {
        setWatch(null)
        latest.current.onFinished(row)
      } else if (Date.now() - startedAt >= GIVE_UP_MS) {
        setWatch(null)
        latest.current.onGiveUp()
      } else {
        timer = window.setTimeout(poll, POLL_MS)
      }
    }
    timer = window.setTimeout(poll, POLL_MS)
    return () => {
      ctrl.abort()
      window.clearTimeout(timer)
    }
  }, [watch])

  const start = useCallback((before: number | null) => setWatch({ before }), [])
  return { syncing: watch !== null, start }
}
