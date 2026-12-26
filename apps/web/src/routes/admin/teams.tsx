import { useState } from 'react'
import { useSlugSuggest } from '../../lib/use-slug-suggest'
import { Button, Checkbox, TextInput } from '@mantine/core'
import { useNavigate } from 'react-router-dom'
import { FormModalShell } from '../../components/form-modal-shell'
import { ListPageShell } from '../../components/list-page-shell'
import { adminCreateTeam, fetchAdminTeams } from '../../lib/api'
import { SortTh } from '../../components/admin-bits'
import { ListSearch, ListToolbar, NoMatches } from '../../components/list-toolbar'
import { clickableRow } from '../../lib/a11y'
import { explain as explainBase } from '../../lib/explain'
import { useBusyAction } from '../../lib/use-busy'
import { useListSearch } from '../../lib/use-list-search'
import { useLoad } from '../../lib/use-load'
import { useTableSort } from '../../lib/use-table-sort'

/** Admin · Teams. A team opens on its own page (team-page.tsx). */
export function AdminTeams() {
  const { data: teams, error } = useLoad(fetchAdminTeams, [], { explain })
  const [createOpen, setCreateOpen] = useState(false)
  const nav = useNavigate()
  const open = (id: string) => nav(`/app/admin/teams/${encodeURIComponent(id)}`)
  const search = useListSearch(teams, (t) => [t.displayName, t.slug, t.description, t.idpGroup])
  const sort = useTableSort(
    search.filtered,
    {
      displayName: (t) => t.displayName.toLowerCase(),
      slug: (t) => t.slug,
      description: (t) => t.description?.toLowerCase(),
      idpGroup: (t) => t.idpGroup,
      managedByIdp: (t) => t.managedByIdp
    },
    { key: 'displayName', descFirst: ['managedByIdp'] }
  )
  const rows = sort.sorted

  return (
    <>
      <ListPageShell
        title="Admin · Teams"
        action={<Button onClick={() => setCreateOpen(true)}>+ New team</Button>}
        toolbar={
          teams && teams.length > 0 ? (
            <ListToolbar shown={rows?.length} total={teams.length} noun="team">
              <ListSearch
                label="Search teams"
                placeholder="Search by name, slug or IdP group…"
                value={search.query}
                onChange={search.setQuery}
              />
            </ListToolbar>
          ) : null
        }
        error={error}
        loading={!teams && !error}
        empty={
          teams && teams.length === 0 ? (
            <>
              No teams yet. Click <strong>+ New team</strong> to create the first one.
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
                <SortTh sort={sort} column="idpGroup" label="IdP group" />
                <SortTh sort={sort} column="managedByIdp" label="Managed by IdP" />
              </tr>
            </thead>
            <tbody>
              {rows.map((t) => (
                <tr key={t.id} {...clickableRow(() => open(t.id))}>
                  <td style={{ fontWeight: 500 }}>{t.displayName}</td>
                  <td className="text-muted">
                    <code>{t.slug}</code>
                  </td>
                  <td className="text-muted">{t.description ?? '—'}</td>
                  <td className="text-muted">
                    {t.idpGroup ? <code style={{ fontSize: 11 }}>{t.idpGroup}</code> : '—'}
                  </td>
                  <td className="text-muted">{t.managedByIdp ? 'Yes' : 'No'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </ListPageShell>

      {createOpen && (
        <CreateTeamModal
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

// Conditionally mounted by the caller (`{createOpen && <CreateTeamModal/>}`),
// so all state resets for free on close — no `opened` prop / reset effect.
function CreateTeamModal({
  onClose,
  onCreated
}: {
  onClose: () => void
  onCreated: (id: string) => void
}) {
  const [displayName, setDisplayName] = useState('')
  const slugField = useSlugSuggest('team', displayName)
  const [description, setDescription] = useState('')
  const [idpGroup, setIdpGroup] = useState('')
  const [managedByIdp, setManagedByIdp] = useState(false)
  const { busy, error, run: withBusy } = useBusyAction({ explain })

  const submit = () =>
    withBusy(async () => {
      const created = await adminCreateTeam({
        slug: slugField.slug.trim(),
        displayName: displayName.trim(),
        description: description.trim() || null,
        idpGroup: idpGroup.trim() || null,
        managedByIdp
      })
      onCreated(created.id)
    }, 'Create')

  return (
    <FormModalShell
      title="New team"
      error={error}
      busy={busy}
      submitLabel="Create"
      submitDisabled={!slugField.slug.trim() || !displayName.trim()}
      onSubmit={submit}
      onClose={onClose}
    >
      <TextInput
        label="Display name"
        placeholder="Platform"
        value={displayName}
        onChange={(e) => setDisplayName(e.currentTarget.value)}
      />
      <TextInput
        label="Slug"
        placeholder="team-platform"
        value={slugField.slug}
        onChange={(e) => slugField.setSlug(e.currentTarget.value)}
        description="Auto-filled from the name; edit to customise. Must start with team-."
      />
      <TextInput
        label="Description"
        placeholder="Optional"
        value={description}
        onChange={(e) => setDescription(e.currentTarget.value)}
      />
      <TextInput
        label="IdP group"
        placeholder="google:eng@example.com or github:acme/platform"
        value={idpGroup}
        onChange={(e) => setIdpGroup(e.currentTarget.value)}
        description="Optional. Reserved for future SSO/group-sync — no automatic membership today."
      />
      <Checkbox
        label="Managed by IdP"
        description="Flag intent — sync logic not implemented yet."
        checked={managedByIdp}
        onChange={(e) => setManagedByIdp(e.currentTarget.checked)}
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
