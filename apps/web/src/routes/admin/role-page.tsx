import { useState } from 'react'
import { Alert, Button, Group, Stack, Text, TextInput } from '@mantine/core'
import { Link, useNavigate, useParams } from 'react-router-dom'
import type { AdminRoleRow } from '@ctxlayer/shared'
import { Section } from '../../components/admin-bits'
import { DetailPage, DetailPageLoading, SaveBar } from '../../components/detail-page'
import { adminDeleteRole, adminPatchRole, fetchAdminRoles } from '../../lib/api'
import { useDialogs } from '../../lib/dialogs'
import { useBusyAction } from '../../lib/use-busy'
import { useListItem } from '../../lib/use-list-item'
import { explain } from './roles'

const LIST = '/app/admin/roles'

/** One role on its own page: `/app/admin/roles/:id`. */
export function RolePage() {
  const id = useParams().id ?? ''
  const { item, error, reload } = useListItem(fetchAdminRoles, id, {
    explain,
    missing: 'This role does not exist (any more).'
  })
  if (!item) return <DetailPageLoading backTo={LIST} backLabel="Roles" error={error} />
  return <RoleDetail role={item} reload={reload} />
}

function RoleDetail({ role, reload }: { role: AdminRoleRow; reload: () => Promise<void> }) {
  const nav = useNavigate()
  const { confirm } = useDialogs()
  const [slug, setSlug] = useState(role.slug)
  const [displayName, setDisplayName] = useState(role.displayName)
  const [description, setDescription] = useState(role.description ?? '')
  const { busy, error, run: withBusy } = useBusyAction({ explain })

  const dirty =
    slug.trim() !== role.slug ||
    displayName.trim() !== role.displayName ||
    description.trim() !== (role.description ?? '')

  const save = () =>
    withBusy(async () => {
      const trimmedSlug = slug.trim()
      await adminPatchRole(role.id, {
        // Send slug only when it actually changed (grandfathered roles can
        // be edited without being forced to re-slug; the role- prefix is
        // enforced only on a real rename).
        ...(trimmedSlug !== role.slug ? { slug: trimmedSlug } : {}),
        displayName: displayName.trim(),
        description: description.trim() || null
      })
      await reload()
    }, 'Save')

  const remove = () =>
    withBusy(async () => {
      const ok = await confirm({
        title: 'Delete role?',
        message: `Delete role "${role.displayName}"? Members lose it, and any upstream/tool ACL that grants only this role stops matching anyone (safe deny direction).`,
        confirmLabel: 'Delete',
        danger: true
      })
      if (!ok) return
      await adminDeleteRole(role.id)
      nav(LIST)
    }, 'Delete')

  return (
    <DetailPage
      backTo={LIST}
      backLabel="Roles"
      title={role.displayName}
      subtitle={
        <>
          <code>{role.slug}</code> · {role.memberCount} member{role.memberCount === 1 ? '' : 's'}
        </>
      }
      alerts={
        error && (
          <Alert color="red" variant="light" radius="sm" mb="md">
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
                <SaveBar
                  dirty={dirty}
                  busy={busy}
                  disabled={!slug.trim() || !displayName.trim()}
                  onSave={save}
                  onReset={() => {
                    setSlug(role.slug)
                    setDisplayName(role.displayName)
                    setDescription(role.description ?? '')
                  }}
                />
              </Stack>
              <Section title="Members">
                <Text fz="sm">
                  {role.memberCount} member{role.memberCount === 1 ? '' : 's'}. A role is given to a
                  person on their page, under <Link to="/app/admin/users">Users</Link> → Access.
                </Text>
              </Section>
              <Section title="Delete">
                <Stack gap="xs">
                  <Text fz="sm">
                    Members lose the role, and access rules that grant only this role stop matching
                    anyone.
                  </Text>
                  <Group>
                    <Button variant="default" color="red" disabled={busy} onClick={remove}>
                      Delete this role…
                    </Button>
                  </Group>
                </Stack>
              </Section>
            </>
          )
        }
      ]}
    />
  )
}
