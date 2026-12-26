import { isValidElement, type ReactNode } from 'react'
import { Alert, Group, Title } from '@mantine/core'
import { Loading, PageState } from './page-state'

/**
 * The skeleton every list page shares, top to bottom:
 *
 *   title (+ a badge)                         the page's primary action
 *   description
 *   toolbar: search · filters                              n of m rows
 *   error
 *   loading | empty | the table
 *
 * The TABLE stays in the route file — column sets, cell renderers and
 * badges differ everywhere, and a column-config prop is exactly the
 * config monster the 2026-08 review warns against. What IS shared: where
 * things go (`toolbar` = `<ListToolbar>` with a `<ListSearch>`), how rows
 * are found (`useListSearch`) and ordered (`useTableSort` + `<SortTh>`),
 * and what the page shows when it has nothing (`PageState`).
 *
 * `empty` is shown (instead of children) when the caller passes it
 * non-null — the caller owns the "is it empty" decision since it owns
 * the data shape.
 */
export function ListPageShell({
  title,
  titleExtra,
  action,
  description,
  toolbar,
  error,
  loading,
  empty,
  children
}: {
  title: string
  /** Sits next to the title: a count badge that needs attention. */
  titleExtra?: ReactNode
  /** The `+ New …` button (or null for read-only pages). */
  action?: ReactNode
  /** Optional intro blurb under the header (always visible). */
  description?: ReactNode
  /** Search and filters: a `<ListToolbar>`. Hidden while there is nothing to search. */
  toolbar?: ReactNode
  error: string | null
  loading: boolean
  /** What to say when the list has nothing. Pass a `<PageState>` to pick the mood. */
  empty?: ReactNode
  children: ReactNode
}) {
  return (
    <>
      <Group justify="space-between" align="center" mb="md" gap="md">
        <Group gap="sm" align="center">
          <Title order={2}>{title}</Title>
          {titleExtra}
        </Group>
        {action}
      </Group>
      {description}
      {toolbar}
      {error && (
        <Alert color="red" variant="light" radius="sm" mb="md">
          {error}
        </Alert>
      )}
      {loading && <Loading />}
      {!loading &&
        (empty ? (
          isValidElement(empty) && empty.type === PageState ? (
            empty
          ) : (
            <PageState mood="empty">{empty}</PageState>
          )
        ) : (
          children
        ))}
    </>
  )
}
