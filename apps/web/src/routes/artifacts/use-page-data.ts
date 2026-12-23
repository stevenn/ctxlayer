import { useEffect, useRef, useState } from 'react'
import {
  ArtifactDataError,
  type ArtifactData,
  type PageDataError,
  type PageMessage
} from '@ctxlayer/shared'
import { changeArtifactData, fetchArtifactData } from '../../lib/api'
import { ApiError } from '../../lib/api/core'

const REFRESH_MS = 10_000
// A page that keeps asking gets what we have.
const FRESH_MS = 1_000
const MAX_WAITING = 60

export type PageDataRequest = Extract<PageMessage, { type: 'data-load' | 'data-change' }>

/**
 * The shared data of the open page: does what the page asks for, with the person's
 * own session, and keeps the page up to date once it has asked for data. The page
 * names keys and values only. Which artifact it is about is decided here.
 */
export function usePageData({
  artifactId,
  earlierVersion,
  onData
}: {
  artifactId: string
  /** What is shown is not the published version. It reads the data but leaves it alone. */
  earlierVersion: boolean
  onData: (data: ArtifactData) => void
}) {
  // What the page was last told. Null until a page asks for data.
  const [used, setUsed] = useState<{ canWrite: boolean } | null>(null)
  const data = useRef<ArtifactData | null>(null)
  // The page has `data`.
  const sent = useRef(false)
  const fetchedAt = useRef(-FRESH_MS)
  const waiting = useRef(0)
  const latest = useRef({ earlierVersion, onData })
  latest.current = { earlierVersion, onData }

  // One at a time: an older answer must not arrive after a newer one.
  const queue = useRef<Promise<unknown>>(Promise.resolve())
  function inTurn<T>(job: () => Promise<T>): Promise<T> {
    waiting.current++
    const result = queue.current.then(job).finally(() => {
      waiting.current--
    })
    queue.current = result.catch(() => {})
    return result
  }

  async function refresh() {
    const next = await fetchArtifactData(artifactId, data.current?.version)
    fetchedAt.current = Date.now()
    if (next) data.current = next
    if (next || !sent.current) send()
  }

  function send() {
    if (!data.current) return
    sent.current = true
    const readOnly = latest.current.earlierVersion
    const canWrite = data.current.canWrite && !readOnly
    setUsed((now) => (now?.canWrite === canWrite ? now : { canWrite }))
    latest.current.onData({ ...data.current, canWrite })
  }

  /** Null when it is done, else why not. */
  function handle(message: PageDataRequest): Promise<PageDataError | null> {
    if (message.type === 'data-change' && earlierVersion) return Promise.resolve('earlier_version')
    if (waiting.current >= MAX_WAITING) return Promise.resolve('rate_limited')
    return inTurn(async () => {
      try {
        if (message.type === 'data-load' && Date.now() - fetchedAt.current < FRESH_MS) {
          if (!sent.current) send()
          return null
        }
        if (message.type === 'data-change') {
          const { key, personal, json } = message
          const value = json === undefined ? {} : { value: JSON.parse(json) as unknown }
          await changeArtifactData(artifactId, { key, personal, ...value })
          // It is saved, also when the new state cannot be read now. A later one will be.
          await refresh().catch(() => {
            fetchedAt.current = -FRESH_MS
          })
          return null
        }
        await refresh()
        return null
      } catch (err) {
        return reasonOf(err)
      }
    })
  }

  const inUse = used !== null
  useEffect(() => {
    if (!inUse) return
    let busy = false
    const update = async () => {
      if (busy || document.hidden) return
      busy = true
      // Best effort: the next one may work.
      await inTurn(() => refresh()).catch(() => {})
      busy = false
    }
    const timer = setInterval(update, REFRESH_MS)
    window.addEventListener('focus', update)
    document.addEventListener('visibilitychange', update)
    return () => {
      clearInterval(timer)
      window.removeEventListener('focus', update)
      document.removeEventListener('visibilitychange', update)
    }
  }, [inUse, artifactId])

  return {
    used,
    handle,
    /** After a change in the app. Only for a page that uses data: this must not make it one. */
    refresh: async () => {
      if (inUse) await inTurn(() => refresh()).catch(() => {})
    },
    /** Another page is loaded. It may not use data. */
    reset: () => {
      sent.current = false
      setUsed(null)
    }
  }
}

function reasonOf(err: unknown): PageDataError {
  const body = err instanceof ApiError ? (err.body as { error?: unknown } | null) : null
  const known = ArtifactDataError.safeParse(body?.error)
  return known.success ? known.data : 'unavailable'
}
