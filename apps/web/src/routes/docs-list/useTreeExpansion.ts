import { useCallback, useState } from 'react'
import type { DocSummary } from '@ctxlayer/shared'

const STORAGE_KEY = 'ctxlayer.docTree.open'

/** Identity of a folder row. `sourceId` is the repo, or null for Home. */
export function folderKey(sourceId: string | null, path: string | null): string {
  return `${sourceId ?? 'home'}:${path ?? '/'}`
}

function load(): Record<string, boolean> {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}')
    return raw && typeof raw === 'object' && !Array.isArray(raw)
      ? (raw as Record<string, boolean>)
      : {}
  } catch {
    return {}
  }
}

export interface TreeExpansion {
  isOpen: (key: string, byDefault: boolean) => boolean
  setOpen: (key: string, open: boolean) => void
  /** Open every folder above a doc, so its row shows. */
  reveal: (doc: DocSummary) => void
}

/** Which folders are open. Remembered per browser; only explicit choices are stored. */
export function useTreeExpansion(): TreeExpansion {
  const [open, setOpenState] = useState(load)

  const apply = useCallback((changes: Record<string, boolean>) => {
    setOpenState((prev) => {
      const next = { ...prev, ...changes }
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
      } catch {
        /* private mode / quota — it just won't persist */
      }
      return next
    })
  }, [])

  const isOpen = useCallback((key: string, byDefault: boolean) => open[key] ?? byDefault, [open])
  const setOpen = useCallback((key: string, value: boolean) => apply({ [key]: value }), [apply])
  const reveal = useCallback(
    (doc: DocSummary) => {
      const changes: Record<string, boolean> = { [folderKey(doc.gitSourceId, null)]: true }
      const segments = doc.folder?.slice(1).split('/') ?? []
      segments.forEach((_, i) => {
        changes[folderKey(doc.gitSourceId, `/${segments.slice(0, i + 1).join('/')}`)] = true
      })
      apply(changes)
    },
    [apply]
  )

  return { isOpen, setOpen, reveal }
}
