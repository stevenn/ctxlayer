import { useState } from 'react'
import { Alert, Badge, Button, Group, MultiSelect, Stack, Switch, Text } from '@mantine/core'
import { Link, useNavigate, useParams } from 'react-router-dom'
import type { AdminUserRow, AdminUserTeam, Role } from '@ctxlayer/shared'
import { KV, Section } from '../../components/admin-bits'
import { DetailPage, DetailPageLoading } from '../../components/detail-page'
import {
  adminDeleteUser,
  adminPatchUserRole,
  adminReactivateUser,
  adminRejectUser,
  adminRevokeUserCredentials,
  adminSuspendUser,
  fetchAdminUsers,
  fetchRoles,
  putUserRoles
} from '../../lib/api'
import { useDialogs } from '../../lib/dialogs'
import { absDateTime } from '../../lib/time'
import { useBusyAction } from '../../lib/use-busy'
import { useListItem } from '../../lib/use-list-item'
import { useLoad } from '../../lib/use-load'
import { StatusBadge, explain } from './users'

const LIST = '/app/admin/users'

/** One user on their own page: `/app/admin/users/:id?tab=…`. */
export function UserPage() {
  const id = useParams().id ?? ''
  const { item, error, reload } = useListItem(fetchAdminUsers, id, {
    explain,
    missing: 'This user does not exist (any more).'
  })
  if (!item) return <DetailPageLoading backTo={LIST} backLabel="Users" error={error} />
  return <UserDetail user={item} reload={reload} />
}

function UserDetail({ user, reload }: { user: AdminUserRow; reload: () => Promise<void> }) {
  const nav = useNavigate()
  const { confirm } = useDialogs()
  const [error, setError] = useState<string | null>(null)
  const [info, setInfo] = useState<string | null>(null)
  // Local switch state mirrors server until persisted (optimistic UI
  // would be nice but we want to surface the last-admin guard error).
  const [isAdmin, setIsAdmin] = useState(user.role === 'admin')
  // Roles list is best-effort; the section just shows a loader on failure.
  const { data: allRoles } = useLoad(fetchRoles, [], { onError: () => {} })
  const [roleIds, setRoleIds] = useState<string[]>(user.roles.map((r) => r.id))

  const { busy, run: withBusy } = useBusyAction({
    explain,
    setError,
    onStart: () => setInfo(null)
  })

  const toggleRole = (next: boolean) =>
    withBusy(
      async () => {
        const nextRole: Role = next ? 'admin' : 'user'
        try {
          await adminPatchUserRole(user.id, { role: nextRole })
        } catch (err) {
          // Bounce the switch back on failure (e.g. last-admin guard).
          setIsAdmin(user.role === 'admin')
          throw err
        }
        setIsAdmin(next)
        await reload()
      },
      next ? 'Promote to admin' : 'Demote to user'
    )

  const saveRoles = (next: string[]) =>
    withBusy(async () => {
      const prev = roleIds
      setRoleIds(next)
      try {
        await putUserRoles(user.id, next)
      } catch (err) {
        setRoleIds(prev) // bounce back on failure
        throw err
      }
      await reload()
    }, 'Update roles')

  const revokeCreds = () =>
    withBusy(async () => {
      const ok = await confirm({
        title: 'Revoke credentials?',
        message: `Revoke all upstream credentials for ${user.email}? They'll need to re-connect every upstream on /upstreams after this.`,
        confirmLabel: 'Revoke',
        danger: true
      })
      if (!ok) return
      const { removed } = await adminRevokeUserCredentials(user.id)
      setInfo(
        removed === 0
          ? 'No credentials were stored — nothing to revoke.'
          : `Revoked ${removed} credential${removed === 1 ? '' : 's'}.`
      )
      await reload()
    }, 'Revoke credentials')

  // ----- lifecycle -----
  const reactivate = (label: string) =>
    withBusy(async () => {
      await adminReactivateUser(user.id)
      await reload()
    }, label)

  const suspend = () =>
    withBusy(async () => {
      const ok = await confirm({
        title: 'Suspend user?',
        message: `Suspend ${user.email}? They're signed out immediately and any live MCP/agent tokens are revoked — they can't sign in or use the MCP server until reactivated (which requires reconnecting their MCP client). Reversible; audit history is kept.`,
        confirmLabel: 'Suspend',
        danger: true
      })
      if (!ok) return
      const { revokedGrants, complete } = await adminSuspendUser(user.id)
      setInfo(
        complete === false
          ? `Suspended, but token revocation was incomplete (revoked ${revokedGrants}) — an open MCP session may survive. Retry the suspend to finish.`
          : revokedGrants > 0
            ? `Suspended. Revoked ${revokedGrants} active token${revokedGrants === 1 ? '' : 's'} — their MCP/agent sessions are cut.`
            : 'Suspended. No active MCP tokens to revoke.'
      )
      await reload()
    }, 'Suspend')

  const reject = () =>
    withBusy(async () => {
      const ok = await confirm({
        title: 'Reject request?',
        message: `Reject ${user.email}'s pending access request? Their record is removed. They can request again later.`,
        confirmLabel: 'Reject',
        danger: true
      })
      if (!ok) return
      await adminRejectUser(user.id)
      nav(LIST)
    }, 'Reject')

  const remove = () =>
    withBusy(async () => {
      const ok = await confirm({
        title: 'Delete user?',
        message: `Permanently delete ${user.email}? Removes team/role memberships and stored credentials, de-attributes authored docs, and reassigns any skills they own to you. If they're still on the IdP allowlist they'll re-appear on next sign-in.`,
        confirmLabel: 'Delete',
        danger: true
      })
      if (!ok) return
      await adminDeleteUser(user.id)
      nav(LIST)
    }, 'Delete')

  return (
    <DetailPage
      backTo={LIST}
      backLabel="Users"
      title={user.name || user.email}
      badges={
        <>
          <StatusBadge status={user.status} />
          {user.role === 'admin' && (
            <Badge color="violet" variant="filled">
              admin
            </Badge>
          )}
        </>
      }
      subtitle={user.name ? user.email : undefined}
      alerts={
        <>
          {error && (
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
          )}
          {info && (
            <Alert
              color="green"
              variant="light"
              radius="sm"
              mb="md"
              withCloseButton
              onClose={() => setInfo(null)}
            >
              {info}
            </Alert>
          )}
        </>
      }
      tabs={[
        {
          value: 'overview',
          label: 'Overview',
          content: (
            <>
        <Section title="Identity">
          <Stack gap={4}>
            <KV k="Email" v={user.email} />
            <KV k="Name" v={user.name ?? '—'} />
            <KV k="IdP" v={user.idp} />
            <KV k="User id" v={<code style={{ fontSize: 11 }}>{user.id}</code>} />
            <KV k="Created" v={absDateTime(user.createdAt)} />
            <KV k="Last seen" v={user.lastSeenAt ? absDateTime(user.lastSeenAt) : '—'} />
          </Stack>
        </Section>
        <Section title="Lifecycle">
          <Stack gap={8}>
            {user.status === 'pending' ? (
              <>
                <Text fz="xs" c="dimmed">
                  Awaiting approval. Approving grants access; rejecting removes the request.
                </Text>
                <Group justify="flex-end" gap="xs">
                  <Button size="xs" variant="default" color="red" onClick={reject} disabled={busy}>
                    Reject
                  </Button>
                  <Button size="xs" onClick={() => reactivate('Approve')} disabled={busy}>
                    Approve
                  </Button>
                </Group>
              </>
            ) : (
              <Group justify="flex-end" gap="xs">
                {user.status === 'suspended' ? (
                  <Button size="xs" onClick={() => reactivate('Reactivate')} disabled={busy}>
                    Reactivate
                  </Button>
                ) : (
                  <Button size="xs" variant="default" color="orange" onClick={suspend} disabled={busy}>
                    Suspend
                  </Button>
                )}
                <Button size="xs" variant="default" color="red" onClick={remove} disabled={busy}>
                  Delete…
                </Button>
              </Group>
            )}
          </Stack>
        </Section>
            </>
          )
        },
        {
          value: 'access',
          label: 'Access',
          content: (
            <>
        <Section title="Administrator">
          <Switch
            label="Administrator"
            description="Admins can see the /app/admin/* surface, manage users, upstreams, and visibility."
            checked={isAdmin}
            onChange={(e) => toggleRole(e.currentTarget.checked)}
            disabled={busy}
          />
        </Section>
        <Section title="Org roles">
          <Stack gap={6}>
            <Text fz="xs" c="dimmed">
              Cross-cutting org roles (engineering, qa, …). Gate upstreams + tools. Manage the set
              under <Link to="/app/admin/roles">Roles</Link>.
            </Text>
            <MultiSelect
              placeholder={allRoles ? 'Assign roles…' : 'Loading roles…'}
              data={(allRoles ?? []).map((r) => ({ value: r.id, label: r.displayName }))}
              value={roleIds}
              onChange={saveRoles}
              disabled={busy || !allRoles}
              searchable
              clearable
              comboboxProps={{ withinPortal: true }}
            />
            {allRoles && allRoles.length === 0 && (
              <Text fz="xs" c="dimmed">
                No roles defined yet — create some under <Link to="/app/admin/roles">Roles</Link>.
              </Text>
            )}
          </Stack>
        </Section>
        <Section title="Team membership">
          {user.teams.length === 0 ? (
            <Text fz="xs" c="dimmed">
              Not a member of any team. Members are added on a team's page, under{' '}
              <Link to="/app/admin/teams">Teams</Link> → Members.
            </Text>
          ) : (
            <Stack gap={4}>
              {user.teams.map((t) => (
                <TeamPill key={t.id} team={t} />
              ))}
            </Stack>
          )}
        </Section>
            </>
          )
        },
        {
          value: 'credentials',
          label: `Credentials (${user.credentialCount})`,
          content: (
        <Section title="Upstream credentials">
          <Stack gap={6}>
            <Text fz="xs" c="dimmed">
              {user.credentialCount === 0
                ? 'No upstream credentials on file.'
                : `${user.credentialCount} credential${user.credentialCount === 1 ? '' : 's'} stored (paste-bearer + OAuth combined).`}
            </Text>
            <Group justify="flex-end">
              <Button
                size="xs"
                variant="default"
                color="red"
                onClick={revokeCreds}
                disabled={busy || user.credentialCount === 0}
              >
                Revoke all credentials
              </Button>
            </Group>
          </Stack>
        </Section>
          )
        }
      ]}
    />
  )
}

function TeamPill({ team }: { team: AdminUserTeam }) {
  return (
    <Group
      justify="space-between"
      px="sm"
      py={6}
      style={{ border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)' }}
    >
      <div style={{ minWidth: 0 }}>
        <Text fz="sm">
          <Link to={`/app/admin/teams/${encodeURIComponent(team.id)}`}>{team.displayName}</Link>
        </Text>
        <Text fz="xs" c="dimmed">
          <code>{team.slug}</code>
        </Text>
      </div>
      <Badge color={team.role === 'lead' ? 'blue' : 'gray'} variant="light">
        {team.role}
      </Badge>
    </Group>
  )
}
