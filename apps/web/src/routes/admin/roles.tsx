import { useState } from 'react'
import { useSlugSuggest } from '../../lib/use-slug-suggest'
import { Button, Text, TextInput } from '@mantine/core'
import { useNavigate } from 'react-router-dom'
import { FormModalShell } from '../../components/form-modal-shell'
import { SortTh } from '../../components/admin-bits'
import { ListPageShell } from '../../components/list-page-shell'
import { ListSearch, ListToolbar, NoMatches } from '../../components/list-toolbar'
import { clickableRow } from '../../lib/a11y'
import { adminCreateRole, fetchAdminRoles } from '../../lib/api'
import { explain as explainBase } from '../../lib/explain'
import { useBusyAction } from '../../lib/use-busy'
import { useListSearch } from '../../lib/use-list-search'
import { useLoad } from '../../lib/use-load'
import { useTableSort } from '../../lib/use-table-sort'

/**
 * Admin · Roles — the cross-cutting org-role axis (engineering, qa,
 * product). Roles gate whole upstreams (Admin · MCP servers → Visibility)
 * and individual tools (→ Tool access). Membership is assigned per-user
 * on Admin · Users. A role opens on its own page (role-page.tsx).
 */
export function AdminRoles() {
  const { data: roles, error } = useLoad(fetchAdminRoles, [], { explain })
  const [createOpen, setCreateOpen] = useState(false)
  const nav = useNavigate()
  const open = (id: string) => nav(`/app/admin/roles/${encodeURIComponent(id)}`)
  const search = useListSearch(roles, (r) => [r.displayName, r.slug, r.description])
  const sort = useTableSort(
    search.filtered,
    {
      displayName: (r) => r.displayName.toLowerCase(),
      slug: (r) => r.slug,
      description: (r) => r.description?.toLowerCase(),
      memberCount: (r) => r.memberCount
    },
    { key: 'displayName', descFirst: ['memberCount'] }
  )
  const rows = sort.sorted

  return (
    <>
      <ListPageShell
        title="Admin · Roles"
        action={<Button onClick={() => setCreateOpen(true)}>+ New role</Button>}
        description={
          <Text fz="xs" c="dimmed" mb="md">
            Roles cut across teams (a user has a team <em>and</em> one-or-more roles). Use them to
            gate upstreams + individual tools. Assign members on Admin · Users.
          </Text>
        }
        toolbar={
          roles && roles.length > 0 ? (
            <ListToolbar shown={rows?.length} total={roles.length} noun="role">
              <ListSearch
                label="Search roles"
                placeholder="Search by name, slug or description…"
                value={search.query}
                onChange={search.setQuery}
              />
            </ListToolbar>
          ) : null
        }
        error={error}
        loading={!roles && !error}
        empty={
          roles && roles.length === 0 ? (
            <>
              No roles yet. Click <strong>+ New role</strong> to create the first one (e.g.
              engineering, qa, product).
            </>
          ) : null
        }
      >
        {rows && rows.length === 0 && <NoMatches onClear={() => search.setQuery('')} />}
        {rows && rows.length > 0 && (
          <table className="data-table">
            <thead>
              <tr>
                <SortTh sort={sort} column="displayName" label="Display name" />
                <SortTh sort={sort} column="slug" label="Slug" />
                <SortTh sort={sort} column="description" label="Description" />
                <SortTh sort={sort} column="memberCount" label="Members" />
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} {...clickableRow(() => open(r.id))}>
                  <td style={{ fontWeight: 500 }}>{r.displayName}</td>
                  <td className="text-muted">
                    <code>{r.slug}</code>
                  </td>
                  <td className="text-muted">{r.description ?? '—'}</td>
                  <td className="text-muted">{r.memberCount}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </ListPageShell>

      {createOpen && (
        <CreateRoleModal
          onClose={() => setCreateOpen(false)}
          onCreated={(id) => {
            setCreateOpen(false)
            open(id)
          }}
        />
      )}
    </>
  )
}

// ----- Create modal ------------------------------------------------------

// Conditionally mounted by the caller (`{createOpen && <CreateRoleModal/>}`),
// so all state resets for free on close — no `opened` prop / reset effect.
function CreateRoleModal({
  onClose,
  onCreated
}: {
  onClose: () => void
  onCreated: (id: string) => void
}) {
  const [displayName, setDisplayName] = useState('')
  const slugField = useSlugSuggest('role', displayName)
  const [description, setDescription] = useState('')
  const { busy, error, run: withBusy } = useBusyAction({ explain })

  const submit = () =>
    withBusy(async () => {
      const created = await adminCreateRole({
        slug: slugField.slug.trim(),
        displayName: displayName.trim(),
        description: description.trim() || null
      })
      onCreated(created.id)
    }, 'Create')

  return (
    <FormModalShell
      title="New role"
      error={error}
      busy={busy}
      submitLabel="Create"
      submitDisabled={!slugField.slug.trim() || !displayName.trim()}
      onSubmit={submit}
      onClose={onClose}
    >
      <TextInput
        label="Display name"
        placeholder="Engineering"
        value={displayName}
        onChange={(e) => setDisplayName(e.currentTarget.value)}
      />
      <TextInput
        label="Slug"
        placeholder="role-engineering"
        value={slugField.slug}
        onChange={(e) => slugField.setSlug(e.currentTarget.value)}
        description="Auto-filled from the name; edit to customise. Must start with role-."
      />
      <TextInput
        label="Description"
        placeholder="Optional"
        value={description}
        onChange={(e) => setDescription(e.currentTarget.value)}
      />
    </FormModalShell>
  )
}

export function explain(err: unknown): string {
  return explainBase(err, {
    403: 'Admin permission required.',
    409: 'That slug is already taken.'
  })
}
