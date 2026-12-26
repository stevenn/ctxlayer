import { useLoad } from './use-load'

/**
 * One row of a list endpoint, for a detail page whose object has no GET of
 * its own (users, teams, roles, products all load in one shot). `error` is
 * set when the load fails OR the list has no such id, so the page can show
 * `DetailPageLoading` until `item` is there.
 */
export function useListItem<T extends { id: string }>(
  fetcher: (signal?: AbortSignal) => Promise<T[]>,
  id: string,
  options: { explain: (err: unknown) => string; missing: string }
): { item: T | null; error: string | null; reload: () => Promise<void> } {
  const { data, error, reload } = useLoad(fetcher, [], { explain: options.explain })
  const item = data?.find((row) => row.id === id) ?? null
  return { item, error: error ?? (data && !item ? options.missing : null), reload }
}
