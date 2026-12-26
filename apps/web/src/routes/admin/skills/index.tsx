import { useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Badge, Button, Group, Select, Text } from '@mantine/core'
import { SortTh } from '../../../components/admin-bits'
import { ListPageShell } from '../../../components/list-page-shell'
import { ListSearch, ListToolbar, NoMatches } from '../../../components/list-toolbar'
import { clickableRow } from '../../../lib/a11y'
import { fetchSkills } from '../../../lib/api'
import { relativeTime } from '../../../lib/time'
import { useListSearch } from '../../../lib/use-list-search'
import { useLoad } from '../../../lib/use-load'
import { useTableSort } from '../../../lib/use-table-sort'
import { personLabel } from '../../../lib/person'
import { explain } from '../../skills/helpers'
import { CreateSkillModal } from '../../skills/CreateSkillModal'
import { LifecycleBadge } from '../../skills/badges'

// 'review' is not a status: it narrows the active set to skills with a
// publish request waiting (client-side — the list is small).
type StatusFilter = 'all' | 'draft' | 'published' | 'archived' | 'review'

export function AdminSkills() {
  const [creating, setCreating] = useState(false)
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all')
  const nav = useNavigate()

  const { data: items, error } = useLoad(
    (signal) =>
      fetchSkills(
        { status: statusFilter === 'all' || statusFilter === 'review' ? undefined : statusFilter },
        signal
      ),
    [statusFilter],
    { explain }
  )

  const scoped = useMemo(
    () =>
      statusFilter === 'review' ? (items?.filter((s) => s.reviewState === 'pending') ?? null) : items,
    [items, statusFilter]
  )
  const search = useListSearch(scoped, (s) => [
    s.title,
    s.slug,
    s.description,
    personLabel(s.createdBy)
  ])
  const sort = useTableSort(
    search.filtered,
    {
      title: (s) => s.title.toLowerCase(),
      slug: (s) => s.slug,
      state: (s) => s.status,
      description: (s) => s.description.toLowerCase(),
      author: (s) => personLabel(s.createdBy).toLowerCase(),
      updatedAt: (s) => s.updatedAt
    },
    { key: 'updatedAt', descFirst: ['updatedAt'] }
  )
  const rows = sort.sorted

  const awaitingReview = items?.filter((s) => s.reviewState === 'pending').length ?? 0

  return (
    <>
      <ListPageShell
        title="Admin · Skills"
        titleExtra={
          awaitingReview > 0 &&
          statusFilter !== 'review' && (
            <Button
              size="compact-xs"
              color="blue"
              variant="light"
              onClick={() => setStatusFilter('review')}
            >
              {awaitingReview} awaiting review
            </Button>
          )
        }
        action={<Button onClick={() => setCreating(true)}>+ New skill</Button>}
        toolbar={
          <ListToolbar shown={rows?.length} total={scoped?.length} noun="skill">
            <ListSearch
              label="Search skills"
              placeholder="Search by title, slug or author…"
              value={search.query}
              onChange={search.setQuery}
            />
            <Select
              size="xs"
              aria-label="Filter by state"
              value={statusFilter}
              onChange={(v) => setStatusFilter((v as StatusFilter) ?? 'all')}
              allowDeselect={false}
              data={[
                { value: 'all', label: 'All states' },
                { value: 'draft', label: 'Draft' },
                { value: 'published', label: 'Published' },
                { value: 'archived', label: 'Archived' },
                { value: 'review', label: 'Awaiting review' }
              ]}
              w={160}
            />
          </ListToolbar>
        }
        error={error}
        loading={!items && !error}
        empty={
          items && items.length === 0 && statusFilter === 'all' ? (
            <>
              No skills yet. Click <b>+ New skill</b> to create the first one.
            </>
          ) : null
        }
      >
        {rows && rows.length === 0 && (
          <NoMatches
            onClear={() => {
              search.setQuery('')
              setStatusFilter('all')
            }}
          >
            {statusFilter === 'review' && !search.query.trim()
              ? 'No publish requests are waiting.'
              : undefined}
          </NoMatches>
        )}

        {rows && rows.length > 0 && (
          <table className="data-table">
            <thead>
              <tr>
                <SortTh sort={sort} column="title" label="Title" />
                <SortTh sort={sort} column="slug" label="Slug" />
                <SortTh sort={sort} column="state" label="State" />
                <SortTh sort={sort} column="description" label="Description" />
                <SortTh sort={sort} column="author" label="Author" />
                <SortTh sort={sort} column="updatedAt" label="Updated" />
              </tr>
            </thead>
            <tbody>
              {rows.map((s) => (
                <tr key={s.id} {...clickableRow(() => nav(`/app/admin/skills/${s.id}`))}>
                  <td style={{ fontWeight: 500 }}>
                    <Group gap="xs" wrap="nowrap">
                      <span>{s.title}</span>
                      {s.isStale && (
                        <Badge
                          color="yellow"
                          variant="light"
                          title="Attached upstream tool schema changed after this skill's last edit — review."
                        >
                          Stale
                        </Badge>
                      )}
                    </Group>
                  </td>
                  <td className="text-muted">
                    <code style={{ fontSize: 11 }}>{s.slug}</code>
                  </td>
                  <td>
                    <LifecycleBadge skill={s} />
                  </td>
                  <td className="text-muted" style={{ maxWidth: 380 }}>
                    <Text fz="xs" c="dimmed" lineClamp={1}>
                      {s.description}
                    </Text>
                  </td>
                  <td className="text-muted" title={s.createdBy?.email || undefined}>
                    {personLabel(s.createdBy)}
                  </td>
                  <td className="text-muted">{relativeTime(s.updatedAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </ListPageShell>

      {creating && (
        <CreateSkillModal
          onClose={() => setCreating(false)}
          onCreated={(id) => {
            setCreating(false)
            nav(`/app/admin/skills/${id}/edit`)
          }}
        />
      )}
    </>
  )
}
