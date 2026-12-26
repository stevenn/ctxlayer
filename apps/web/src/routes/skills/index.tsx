import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Button, Group, Text } from '@mantine/core'
import { SortTh } from '../../components/admin-bits'
import { ListPageShell } from '../../components/list-page-shell'
import { ListSearch, ListToolbar, NoMatches } from '../../components/list-toolbar'
import { clickableRow } from '../../lib/a11y'
import { fetchSkills, skillsBundleUrl } from '../../lib/api'
import { relativeTime } from '../../lib/time'
import { useListSearch } from '../../lib/use-list-search'
import { useLoad } from '../../lib/use-load'
import { useTableSort } from '../../lib/use-table-sort'
import { explain } from './helpers'
import { CreateSkillModal } from './CreateSkillModal'
import { LifecycleBadge } from './badges'
import { personLabel } from '../../lib/person'

/**
 * User-facing skills area (/app/skills). Everyone — not just admins — can
 * author here: the list shows the caller's own skills (private drafts
 * included) plus the org's published library. A skill opens on its own
 * page (SkillPage), whose Publishing tab takes an owner's skill live (or
 * files it for review, when the org requires that). Attaching a skill to an
 * upstream stays admin-only (that tab is hidden for non-admins).
 */
export function SkillsHome() {
  const [creating, setCreating] = useState(false)
  const nav = useNavigate()
  const { data: items, error } = useLoad((signal) => fetchSkills({}, signal), [], { explain })
  const search = useListSearch(items, (s) => [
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
      author: (s) => personLabel(s.createdBy).toLowerCase(),
      updatedAt: (s) => s.updatedAt
    },
    { key: 'updatedAt', descFirst: ['updatedAt'] }
  )
  const rows = sort.sorted

  return (
    <>
      <ListPageShell
        title="Skills"
        action={
          <Group gap="xs">
            <Button
              variant="default"
              component="a"
              href={skillsBundleUrl()}
              download
              title="Download every published skill as a zip of SKILL.md files (unzip into ~/.claude/skills/)"
            >
              Download library
            </Button>
            <Button onClick={() => setCreating(true)}>+ New skill</Button>
          </Group>
        }
        toolbar={
          items && items.length > 0 ? (
            <ListToolbar shown={rows?.length} total={items.length} noun="skill">
              <ListSearch
                label="Search skills"
                placeholder="Search by title, slug or author…"
                value={search.query}
                onChange={search.setQuery}
              />
            </ListToolbar>
          ) : null
        }
        description={
          <Text fz="sm" c="dimmed" mb="md">
            Reusable playbooks your agent can load. Draft and test privately, then publish to the
            org.
          </Text>
        }
        error={error}
        loading={!items && !error}
        empty={
          items && items.length === 0 ? (
            <>
              No skills yet. Click <b>+ New skill</b> to create your first private draft.
            </>
          ) : null
        }
      >
        {rows && rows.length === 0 && <NoMatches onClear={() => search.setQuery('')} />}

        {rows && rows.length > 0 && (
          <table className="data-table">
            <thead>
              <tr>
                <SortTh sort={sort} column="title" label="Title" />
                <SortTh sort={sort} column="slug" label="Slug" />
                <SortTh sort={sort} column="state" label="State" />
                <SortTh sort={sort} column="author" label="Author" />
                <SortTh sort={sort} column="updatedAt" label="Updated" />
              </tr>
            </thead>
            <tbody>
              {rows.map((s) => (
                <tr key={s.id} {...clickableRow(() => nav(`/app/skills/${s.id}`))}>
                  <td style={{ fontWeight: 500 }}>{s.title}</td>
                  <td className="text-muted">
                    <code style={{ fontSize: 11 }}>{s.slug}</code>
                  </td>
                  <td>
                    <LifecycleBadge skill={s} />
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
            nav(`/app/skills/${id}/edit`)
          }}
        />
      )}
    </>
  )
}
