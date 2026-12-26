import { useCallback, useEffect, useRef, useState } from 'react'
import { Alert, Button, Checkbox, Group, Select, Stack, Text, TextInput } from '@mantine/core'
import { Link, useNavigate, useParams } from 'react-router-dom'
import type {
  AdminTeamRow,
  ProductRef,
  TeamMemberRole,
  TeamMemberRow,
  TeamProductsAssignment,
  UserSearchResult
} from '@ctxlayer/shared'
import { Section } from '../../components/admin-bits'
import { DetailPage, DetailPageLoading, SaveBar } from '../../components/detail-page'
import {
  accountIdOf,
  addTeamMember,
  adminDeleteTeam,
  adminPatchTeam,
  fetchAdminTeams,
  fetchProducts,
  fetchTeamMembers,
  fetchTeamProducts,
  putTeamProducts,
  removeTeamMember,
  searchUsers
} from '../../lib/api'
import { useDialogs } from '../../lib/dialogs'
import { useBusyAction } from '../../lib/use-busy'
import { useListItem } from '../../lib/use-list-item'
import { explain } from './teams'

const LIST = '/app/admin/teams'

/** One team on its own page: `/app/admin/teams/:id?tab=…`. */
export function TeamPage() {
  const id = useParams().id ?? ''
  const { item, error, reload } = useListItem(fetchAdminTeams, id, {
    explain,
    missing: 'This team does not exist (any more).'
  })
  if (!item) return <DetailPageLoading backTo={LIST} backLabel="Teams" error={error} />
  return <TeamDetail team={item} reload={reload} />
}

function TeamDetail({ team, reload }: { team: AdminTeamRow; reload: () => Promise<void> }) {
  const nav = useNavigate()
  const { confirm } = useDialogs()
  const [slug, setSlug] = useState(team.slug)
  const [displayName, setDisplayName] = useState(team.displayName)
  const [description, setDescription] = useState(team.description ?? '')
  const [idpGroup, setIdpGroup] = useState(team.idpGroup ?? '')
  const [managedByIdp, setManagedByIdp] = useState(team.managedByIdp)
  const [members, setMembers] = useState<TeamMemberRow[] | null>(null)
  const [products, setProducts] = useState<ProductRef[] | null>(null)
  const [allTeamProducts, setAllTeamProducts] = useState<TeamProductsAssignment[] | null>(null)
  const [error, setError] = useState<string | null>(null)

  // Member-search state
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<UserSearchResult>([])
  const debouncer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const reloadMembers = useCallback(async () => {
    setMembers(await fetchTeamMembers(team.id))
  }, [team.id])

  useEffect(() => {
    const ctrl = new AbortController()
    Promise.all([
      fetchTeamMembers(team.id, ctrl.signal),
      fetchProducts(ctrl.signal),
      fetchTeamProducts(ctrl.signal)
    ]).then(
      ([m, p, tp]) => {
        if (ctrl.signal.aborted) return
        setMembers(m)
        setProducts(p)
        setAllTeamProducts(tp)
      },
      (err) => {
        if (!ctrl.signal.aborted) setError(explain(err))
      }
    )
    return () => ctrl.abort()
  }, [team.id])

  // Member-search debounce
  useEffect(() => {
    if (debouncer.current) clearTimeout(debouncer.current)
    debouncer.current = setTimeout(async () => {
      if (query.trim().length < 2) {
        setResults([])
        return
      }
      try {
        setResults(await searchUsers(query.trim()))
      } catch {
        setResults([])
      }
    }, 180)
    return () => {
      if (debouncer.current) clearTimeout(debouncer.current)
    }
  }, [query])

  const { busy, run: withBusy } = useBusyAction({ explain, setError })

  const savePatch = () =>
    withBusy(async () => {
      const trimmedSlug = slug.trim()
      await adminPatchTeam(team.id, {
        // Only send slug when it actually changed: a grandfathered (pre-
        // prefix) team can be edited without being forced to re-slug, and
        // the `team-` prefix is enforced only on a real rename.
        ...(trimmedSlug !== team.slug ? { slug: trimmedSlug } : {}),
        displayName: displayName.trim(),
        description: description.trim() || null,
        idpGroup: idpGroup.trim() || null,
        managedByIdp
      })
      await reload()
    }, 'Save')

  const onDelete = () =>
    withBusy(async () => {
      const ok = await confirm({
        title: 'Delete team?',
        message: `Delete team "${team.displayName}"? Members and product links are removed.`,
        confirmLabel: 'Delete',
        danger: true
      })
      if (!ok) return
      await adminDeleteTeam(team.id)
      nav(LIST)
    }, 'Delete')

  const addMember = (person: UserSearchResult[number], role: TeamMemberRole) =>
    withBusy(async () => {
      await addTeamMember(team.id, { userId: await accountIdOf(person), role })
      setQuery('')
      setResults([])
      await reloadMembers()
    }, 'Add member')

  const removeMember = (userId: string) =>
    withBusy(async () => {
      await removeTeamMember(team.id, userId)
      await reloadMembers()
    }, 'Remove member')

  // Toggle a single team↔product link by recomputing the full matrix
  // (the PUT replaces the entire set). Cheap for v1.
  const toggleProduct = (productId: string, on: boolean) =>
    withBusy(async () => {
      if (!allTeamProducts) return
      const current = new Set(
        allTeamProducts.filter((r) => r.teamId === team.id).map((r) => r.productId)
      )
      if (on) current.add(productId)
      else current.delete(productId)
      // Reconstruct the full matrix: other teams' rows + this team's new set.
      const other = allTeamProducts.filter((r) => r.teamId !== team.id)
      const next = [
        ...other,
        ...Array.from(current).map((pid) => ({ teamId: team.id, productId: pid }))
      ]
      await putTeamProducts(next)
      setAllTeamProducts(next)
    }, 'Update products')

  const myProductIds = new Set(
    (allTeamProducts ?? []).filter((r) => r.teamId === team.id).map((r) => r.productId)
  )


  const dirty =
    slug.trim() !== team.slug ||
    displayName.trim() !== team.displayName ||
    description.trim() !== (team.description ?? '') ||
    idpGroup.trim() !== (team.idpGroup ?? '') ||
    managedByIdp !== team.managedByIdp

  return (
    <DetailPage
      backTo={LIST}
      backLabel="Teams"
      title={team.displayName}
      subtitle={<code>{team.slug}</code>}
      alerts={
        error && (
          <Alert
            color="red"
            variant="light"
            radius="sm"
            mb="md"
            withCloseButton
            onClose={() => setError(null)}
          >
            {error}
          </Alert>
        )
      }
      tabs={[
        {
          value: 'details',
          label: 'Details',
          content: (
            <>
              <Stack gap="xs">
                <TextInput
                  label="Display name"
                  value={displayName}
                  onChange={(e) => setDisplayName(e.currentTarget.value)}
                />
                <TextInput
                  label="Slug"
                  value={slug}
                  onChange={(e) => setSlug(e.currentTarget.value)}
                />
                <TextInput
                  label="Description"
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
                <SaveBar
                  dirty={dirty}
                  busy={busy}
                  disabled={!slug.trim() || !displayName.trim()}
                  onSave={savePatch}
                  onReset={() => {
                    setSlug(team.slug)
                    setDisplayName(team.displayName)
                    setDescription(team.description ?? '')
                    setIdpGroup(team.idpGroup ?? '')
                    setManagedByIdp(team.managedByIdp)
                  }}
                />
              </Stack>
              <Section title="Delete">
                <Stack gap="xs">
                  <Text fz="sm">Removes the team with its members and product links.</Text>
                  <Group>
                    <Button variant="default" color="red" disabled={busy} onClick={onDelete}>
                      Delete this team…
                    </Button>
                  </Group>
                </Stack>
              </Section>
            </>
          )
        },
        {
          value: 'members',
          label: members ? `Members (${members.length})` : 'Members',
          content: (
          <Stack gap={6}>
            <TextInput
              size="xs"
              aria-label="Add member"
              placeholder="Add by name or email…"
              value={query}
              onChange={(e) => setQuery(e.currentTarget.value)}
            />
            {results.length > 0 && (
              <Stack gap={4}>
                {results.map((u) => (
                  <AddCandidateRow
                    key={u.email}
                    user={u}
                    onAdd={(role) => addMember(u, role)}
                    disabled={busy}
                  />
                ))}
              </Stack>
            )}
            {!members && (
              <Text c="dimmed" fz="xs">
                Loading…
              </Text>
            )}
            {members && members.length === 0 && (
              <Text c="dimmed" fz="xs">
                No members yet.
              </Text>
            )}
            {members && members.length > 0 && (
              <Stack gap={4}>
                {members.map((m) => (
                  <Group
                    key={m.userId}
                    justify="space-between"
                    px="sm"
                    py={6}
                    style={{
                      border: '1px solid var(--border)',
                      borderRadius: 'var(--radius-sm)'
                    }}
                  >
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontSize: 13 }}>
                        <Link to={`/app/admin/users/${encodeURIComponent(m.userId)}`}>{m.email}</Link>
                      </div>
                      <div style={{ fontSize: 11, color: 'var(--text-dim)' }}>
                        {m.name ? `${m.name} · ` : ''}
                        {m.role}
                      </div>
                    </div>
                    <Button
                      size="xs"
                      variant="subtle"
                      color="red"
                      onClick={() => removeMember(m.userId)}
                      disabled={busy}
                    >
                      Remove
                    </Button>
                  </Group>
                ))}
              </Stack>
            )}
          </Stack>
          )
        },
        {
          value: 'products',
          label: `Products (${myProductIds.size})`,
          content: (
            <>
              <Text fz="sm" c="dimmed">
                The products this team works on. Members get what is granted to those products.
              </Text>
          {!products && (
            <Text c="dimmed" fz="xs">
              Loading…
            </Text>
          )}
          {products && products.length === 0 && (
            <Text c="dimmed" fz="xs">
              No products yet. Create one under <Link to="/app/admin/products">Products</Link>.
            </Text>
          )}
          {products && products.length > 0 && (
            <Stack gap={4}>
              {products.map((p) => (
                <Checkbox
                  key={p.id}
                  label={p.displayName}
                  checked={myProductIds.has(p.id)}
                  onChange={(e) => toggleProduct(p.id, e.currentTarget.checked)}
                  disabled={busy || !allTeamProducts}
                />
              ))}
            </Stack>
          )}
            </>
          )
        }
      ]}
    />
  )
}

function AddCandidateRow({
  user,
  onAdd,
  disabled
}: {
  user: UserSearchResult[number]
  onAdd: (role: TeamMemberRole) => void
  disabled: boolean
}) {
  const [role, setRole] = useState<TeamMemberRole>('member')
  return (
    <Group
      justify="space-between"
      px="sm"
      py={6}
      style={{ border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)' }}
    >
      <div style={{ minWidth: 0 }}>
        <div style={{ fontSize: 13 }}>{user.name || user.email}</div>
        {user.name && <div style={{ fontSize: 11, color: 'var(--text-dim)' }}>{user.email}</div>}
      </div>
      <Group gap={4}>
        <Select
          size="xs"
          value={role}
          onChange={(v) => v && setRole(v as TeamMemberRole)}
          data={[
            { value: 'member', label: 'member' },
            { value: 'lead', label: 'lead' }
          ]}
          w={90}
        />
        <Button size="xs" variant="default" onClick={() => onAdd(role)} disabled={disabled}>
          Add
        </Button>
      </Group>
    </Group>
  )
}
