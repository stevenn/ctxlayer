import { useEffect, useSyncExternalStore } from 'react'

/**
 * How many mascots the page itself is showing right now. The stand-in on
 * the user chip reads it, so there is always exactly one mascot in view:
 * the page's own when it has one, the stand-in when it has none.
 */
let count = 0
const listeners = new Set<() => void>()
const emit = () => {
  for (const l of listeners) l()
}
const subscribe = (l: () => void) => {
  listeners.add(l)
  return () => {
    listeners.delete(l)
  }
}

/** Counts a mounted mascot as present, unless it is the stand-in itself. */
export function useMascotPresence(counts: boolean) {
  useEffect(() => {
    if (!counts) return
    count += 1
    emit()
    return () => {
      count -= 1
      emit()
    }
  }, [counts])
}

/** True while no page mascot is mounted. */
export function useNoMascotOnPage(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => count === 0,
    () => false
  )
}
