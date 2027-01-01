import { useCallback, useEffect, useState } from 'react'
import { Alert, Badge, Button, Group, Stack, Text } from '@mantine/core'
import { useNavigate, useParams } from 'react-router-dom'
import type { AdminUpstreamRow, ProductRef, RoleRef, TeamRef } from '@ctxlayer/shared'
import { DetailPage, DetailPageLoading } from '../../../components/detail-page'
import {
  adminDeleteSharedCredentials,
  adminDeleteUpstream,
  adminPatchUpstream,
  adminPutSharedCredentials,
  adminPutUpstreamVisibility,
  adminRefreshUpstreamTools,
  adminShareUpstream,
  deleteUpstreamCredentials,
  fetchAdminUpstream,
  fetchProducts,
  fetchRoles,
  fetchTeams,
  putUpstreamCredentials
} from '../../../lib/api'
import { useDialogs } from '../../../lib/dialogs'
import { useBusyAction } from '../../../lib/use-busy'
import { useOAuthFlashBanner } from '../../../lib/use-oauth-banner'
import { Section, explain } from './helpers'
import { AdvancedForm } from './AdvancedForm'
import { ConnectionSection } from './ConnectionSection'
import { OverviewTab } from './OverviewTab'
import { PrivateSection } from './PrivateSection'
import { SetupForm } from './SetupForm'
import { ToolAccessSection } from './ToolAccessSection'
import { ToolsTab } from './ToolsTab'
import { VisibilitySection } from './VisibilitySection'

const LIST = '/app/admin/upstreams'

/** One upstream on its own page: `/app/admin/upstreams/:id?tab=…`. */
export function UpstreamPage() {
  const upstreamId = useParams().id ?? ''
  const nav = useNavigate()
  const { confirm } = useDialogs()
  const [row, setRow] = useState<AdminUpstreamRow | null>(null)
  const [teams, setTeams] = useState<TeamRef[] | null>(null)
  const [products, setProducts] = useState<ProductRef[] | null>(null)
  const [roles, setRoles] = useState<RoleRef[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const { busy, run: withBusy } = useBusyAction({ explain, setError })
  // The OAuth round-trip comes back to this page with a flash on the URL.
  const { banner, clear: clearBanner } = useOAuthFlashBanner()

  const reload = useCallback(
    async (signal?: AbortSignal) => {
      const r = await fetchAdminUpstream(upstreamId, signal)
      if (!signal?.aborted) setRow(r)
    },
    [upstreamId]
  )

  useEffect(() => {
    const ctrl = new AbortController()
    Promise.all([
      reload(ctrl.signal),
      fetchTeams(ctrl.signal),
      fetchProducts(ctrl.signal),
      fetchRoles(ctrl.signal)
    ]).then(
      ([, t, p, r]) => {
        if (ctrl.signal.aborted) return
        setTeams(t)
        setProducts(p)
        setRoles(r)
      },
      (err) => {
        if (!ctrl.signal.aborted) setError(explain(err))
      }
    )
    return () => ctrl.abort()
  }, [reload])

  if (!row) return <DetailPageLoading backTo={LIST} backLabel="MCP servers" error={error} />

  /** Run a change, then show the row as the server now has it. */
  const change = (label: string, fn: () => Promise<unknown>) =>
    withBusy(async () => {
      await fn()
      await reload()
    }, label)

  const reconnectHow = row.authStrategy === 'user_oauth' ? 'sign in again' : 'paste a new token'

  return (
    <DetailPage
      backTo={LIST}
      backLabel="MCP servers"
      title={row.displayName}
      badges={
        <>
          <Badge color={row.enabled ? 'green' : 'gray'} variant="light">
            {row.enabled ? 'enabled' : 'disabled'}
          </Badge>
          {row.private && (
            <Badge color="violet" variant="light">
              private
            </Badge>
          )}
        </>
      }
      subtitle={
        <>
          <code>{row.slug}</code> · {row.url}
        </>
      }
      alerts={
        <>
          {banner && (
            <Alert
              color={banner.kind === 'ok' ? 'green' : 'red'}
              variant="light"
              radius="sm"
              mb="md"
              withCloseButton
              onClose={clearBanner}
            >
              {banner.message}
            </Alert>
          )}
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
        </>
      }
      tabs={[
        {
          value: 'overview',
          label: 'Overview',
          content: (
            <>
              <OverviewTab row={row} />
              <ConnectionSection
                row={row}
                busy={busy}
                onSaveBearer={(token) =>
                  change('Save token', () => putUpstreamCredentials(upstreamId, { token }))
                }
                onDisconnect={() =>
                  withBusy(async () => {
                    const ok = await confirm({
                      title: 'Disconnect?',
                      message: `Remove your own sign-in for "${row.displayName}"? You will have to ${reconnectHow} before you can refresh its tools.`,
                      confirmLabel: 'Disconnect',
                      danger: true
                    })
                    if (!ok) return
                    await deleteUpstreamCredentials(upstreamId)
                    await reload()
                  }, 'Disconnect')
                }
                onSaveShared={(token) =>
                  change('Save shared token', () => adminPutSharedCredentials(upstreamId, { token }))
                }
                onClearShared={() =>
                  withBusy(async () => {
                    const ok = await confirm({
                      title: 'Clear shared token?',
                      message: `Clear the shared token for "${row.displayName}"? Everyone loses access until a new token is set.`,
                      confirmLabel: 'Clear',
                      danger: true
                    })
                    if (!ok) return
                    await adminDeleteSharedCredentials(upstreamId)
                    await reload()
                  }, 'Clear shared token')
                }
              />
            </>
          )
        },
        {
          value: 'setup',
          label: 'Setup',
          content: (
            <SetupForm
              row={row}
              busy={busy}
              onSave={(patch) => change('Save', () => adminPatchUpstream(upstreamId, patch))}
            />
          )
        },
        {
          value: 'access',
          label: 'Access',
          content: row.private ? (
            <PrivateSection
              busy={busy}
              onShare={() =>
                withBusy(async () => {
                  const ok = await confirm({
                    title: 'Share with org?',
                    message: `Make "${row.displayName}" an org upstream? Other admins will see and manage it, and you can give it to teams, products or roles. Nobody else can use it until you do. This cannot be undone.`,
                    confirmLabel: 'Share'
                  })
                  if (!ok) return
                  setRow(await adminShareUpstream(upstreamId))
                }, 'Share with org')
              }
            />
          ) : (
            <>
              <VisibilitySection
                row={row}
                teams={teams}
                products={products}
                roles={roles}
                busy={busy}
                onSave={(rules) =>
                  change('Save access', () => adminPutUpstreamVisibility(upstreamId, { rules }))
                }
              />
              <ToolAccessSection
                upstreamId={upstreamId}
                teams={teams}
                products={products}
                roles={roles}
              />
            </>
          )
        },
        {
          value: 'tools',
          label: `Tools (${row.toolsCount})`,
          wide: true,
          content: (
            <ToolsTab
              row={row}
              busy={busy}
              onRefresh={() => change('Refresh tools', () => adminRefreshUpstreamTools(upstreamId))}
            />
          )
        },
        {
          value: 'advanced',
          label: 'Advanced',
          content: (
            <>
              <AdvancedForm
                row={row}
                busy={busy}
                onSave={(patch) => change('Save', () => adminPatchUpstream(upstreamId, patch))}
              />
              <Section title="Delete">
                <Stack gap="xs">
                  <Text fz="sm">
                    Removes this upstream with its tool list, access rules and everyone's stored
                    sign-ins. Agents lose its tools at once.
                  </Text>
                  <Group>
                    <Button
                      variant="default"
                      color="red"
                      disabled={busy}
                      onClick={() =>
                        withBusy(async () => {
                          const ok = await confirm({
                            title: 'Delete upstream?',
                            message: `Delete "${row.displayName}"? Its tool list, access rules and everyone's stored sign-ins are removed. This cannot be undone.`,
                            confirmLabel: 'Delete',
                            danger: true
                          })
                          if (!ok) return
                          await adminDeleteUpstream(upstreamId)
                          nav(LIST)
                        }, 'Delete')
                      }
                    >
                      Delete this upstream…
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
