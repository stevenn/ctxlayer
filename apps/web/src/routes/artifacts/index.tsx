import { useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Badge, Checkbox, Group, Select, Text } from '@mantine/core'
import { artifactPath, type ArtifactSummary } from '@ctxlayer/shared'
import { SortTh } from '../../components/admin-bits'
import { ListPageShell } from '../../components/list-page-shell'
import { ListSearch, ListToolbar, NoMatches } from '../../components/list-toolbar'
import { clickableRow } from '../../lib/a11y'
import { fetchArtifacts, fetchMe, fetchProducts, fetchTeams } from '../../lib/api'
import { personLabel } from '../../lib/person'
import { relativeTime } from '../../lib/time'
import { useListSearch } from '../../lib/use-list-search'
import { useLoad } from '../../lib/use-load'
import { useTableSort } from '../../lib/use-table-sort'
import { explain } from './helpers'
import { isPrivate, VisibilityBadge } from './VisibilityBadge'

/**
 * Artifacts (/app/artifacts): the HTML pages the caller may open, meaning
 * their own plus everything shared with them.
 */
export function ArtifactsHome() {
  const nav = useNavigate()
  const [tag, setTag] = useState<string | null>(null)
  const [mine, setMine] = useState(false)
  const [myPrivate, setMyPrivate] = useState(false)

  const { data: items, error } = useLoad((s) => fetchArtifacts(s), [], { explain })
  const quiet = { onError: () => {} }
  const { data: me } = useLoad((s) => fetchMe(s), [], quiet)
  const { data: teams } = useLoad((s) => fetchTeams(s), [], quiet)
  const { data: products } = useLoad((s) => fetchProducts(s), [], quiet)

  const tagOptions = useMemo(() => {
    const names = new Map([...(teams ?? []), ...(products ?? [])].map((o) => [o.id, o.displayName]))
    const used = new Set((items ?? []).flatMap(tagValues))
    return [...used]
      .map((value) => ({ value, label: names.get(value) ?? value }))
      .sort((a, b) => a.label.localeCompare(b.label))
  }, [items, teams, products])

  const isMine = (a: ArtifactSummary) => !!me && a.createdBy?.id === me.id
  const scoped = useMemo(
    () =>
      items?.filter(
        (a) =>
          (!mine || isMine(a)) &&
          (!myPrivate || isPrivate(a)) &&
          (!tag || tagValues(a).includes(tag))
      ) ?? null,
    [items, mine, myPrivate, tag, me]
  )
  const search = useListSearch(scoped, (a) => [
    a.title,
    a.description,
    personLabel(a.createdBy),
    ...a.tags.tags
  ])
  const sort = useTableSort(
    search.filtered,
    {
      title: (a) => a.title.toLowerCase(),
      tags: (a) => a.tags.tags.join(', ').toLowerCase() || null,
      owner: (a) => personLabel(a.createdBy).toLowerCase(),
      updatedAt: (a) => a.updatedAt
    },
    { key: 'updatedAt', descFirst: ['updatedAt'] }
  )
  const rows = sort.sorted

  return (
    <ListPageShell
      title="Artifacts"
      toolbar={
        items && items.length > 0 ? (
          <ListToolbar shown={rows?.length} total={items.length} noun="artifact">
            <ListSearch
              label="Search artifacts"
              placeholder="Search by title, owner or tag…"
              value={search.query}
              onChange={search.setQuery}
            />
            <Select
              size="xs"
              aria-label="Filter by tag"
              placeholder="All tags"
              data={tagOptions}
              value={tag}
              onChange={setTag}
              clearable
              searchable
              w={160}
            />
            <Checkbox
              size="xs"
              label="Mine"
              checked={mine}
              onChange={(e) => setMine(e.currentTarget.checked)}
            />
            <Checkbox
              size="xs"
              label="My private"
              checked={myPrivate}
              onChange={(e) => setMyPrivate(e.currentTarget.checked)}
            />
          </ListToolbar>
        ) : null
      }
      description={
        <Text fz="sm" c="dimmed" mb="md">
          HTML pages published with Claude. A page is private until its owner shares it.
        </Text>
      }
      error={error}
      loading={!items && !error}
      empty={
        items?.length === 0 ? 'No artifacts yet. Pages you publish with Claude appear here.' : null
      }
    >
      {rows && rows.length === 0 && (
        <NoMatches
          onClear={() => {
            search.setQuery('')
            setTag(null)
            setMine(false)
            setMyPrivate(false)
          }}
        />
      )}
      {rows && rows.length > 0 && (
        <table className="data-table">
          <thead>
            <tr>
              <SortTh sort={sort} column="title" label="Title" />
              <SortTh sort={sort} column="tags" label="Tags" />
              <th>Visibility</th>
              <SortTh sort={sort} column="owner" label="Owner" />
              <SortTh sort={sort} column="updatedAt" label="Updated" />
            </tr>
          </thead>
          <tbody>
            {rows.map((a) => (
              <tr key={a.id} {...clickableRow(() => nav(artifactPath(a.id)))}>
                <td>
                  <Group gap={6}>
                    <span style={{ fontWeight: 500 }}>{a.title}</span>
                    {!!a.comments?.new && (
                      <Badge size="xs" variant="light">
                        {a.comments.new} new comment{a.comments.new === 1 ? '' : 's'}
                      </Badge>
                    )}
                  </Group>
                  <Text fz="xs" c="dimmed" lineClamp={1}>
                    {a.description}
                  </Text>
                </td>
                <td className="text-muted">{a.tags.tags.join(', ')}</td>
                <td>
                  <VisibilityBadge artifact={a} />
                </td>
                <td className="text-muted" title={a.createdBy?.email || undefined}>
                  {personLabel(a.createdBy)}
                </td>
                <td className="text-muted">{relativeTime(a.updatedAt)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </ListPageShell>
  )
}

function tagValues(a: ArtifactSummary): string[] {
  return [...a.tags.tags, ...a.tags.teams, ...a.tags.products]
}
