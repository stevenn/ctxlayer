import { useCallback, useEffect, useState } from 'react'
import { Alert, Badge, Button, Group, Stack, Text } from '@mantine/core'
import { useNavigate, useParams } from 'react-router-dom'
import type { AdminGitSourceRow, ProductRef, TeamRef } from '@ctxlayer/shared'
import { KV } from '../../../components/admin-bits'
import { DetailPage, DetailPageLoading } from '../../../components/detail-page'
import {
  adminDeleteGitSharedCredential,
  adminDeleteGitSource,
  adminDeleteGitSourceOAuth,
  adminDeleteGitSyncIdentity,
  adminPatchGitSource,
  adminPutGitSharedCredential,
  adminPutGitSourceOAuth,
  adminPutGitSourceVisibility,
  adminPutGitSyncIdentity,
  adminSyncGitSource,
  deleteGitUserCredential,
  fetchAdminGitSource,
  fetchProducts,
  fetchTeams
} from '../../../lib/api'
import { useDialogs } from '../../../lib/dialogs'
import { useBusyAction } from '../../../lib/use-busy'
import { useOAuthFlashBanner } from '../../../lib/use-oauth-banner'
import { PROVIDER_LABELS, Section, explain, repoLabel, strategyLabel } from './helpers'
import { CreateGitSourceModal } from './CreateGitSourceModal'
import { CredentialsForm } from './CredentialsForm'
import { OAuthSection } from './OAuthSection'
import { SetupForm } from './SetupForm'
import { ScheduledSyncSection, SharedTokenSection, SyncStatusSection } from './SyncSection'
import { VisibilitySection } from './VisibilitySection'
import { useSyncWatch } from './use-sync-watch'

const LIST = '/app/admin/git-sources'

/** What still has to happen before this repository syncs by itself. */
export function nextSteps(row: AdminGitSourceRow): string[] {
  const steps: string[] = []
  if (!row.enabled) steps.push('It is switched off. Turn it on under Setup.')
  const usesShared = row.readStrategy === 'shared_bearer'
  if (usesShared && !row.sharedCredentialConfigured) {
    steps.push('Set the shared token on the Credentials tab — without it nothing can be read.')
  }
  if (row.readStrategy === 'user_oauth' && !row.oauth) {
    steps.push('Register a sign-in app on the Credentials tab, so people can connect.')
  }
  if (!usesShared && !row.syncAsUser) {
    steps.push(
      'The scheduled check is off. Connect your account and choose it on the Credentials tab.'
    )
  }
  return steps
}

/** One mirrored repository on its own page: `/app/admin/git-sources/:id?tab=…`. */
export function GitSourcePage() {
  const sourceId = useParams().id ?? ''
  const nav = useNavigate()
  const { confirm } = useDialogs()
  const [row, setRow] = useState<AdminGitSourceRow | null>(null)
  const [teams, setTeams] = useState<TeamRef[] | null>(null)
  const [products, setProducts] = useState<ProductRef[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [addRepoOpen, setAddRepoOpen] = useState(false)
  const { busy, run: withBusy } = useBusyAction({ explain, setError })
  // The sign-in round-trip comes back to this page with a flash on the URL.
  const { banner, clear: clearBanner } = useOAuthFlashBanner('git_oauth')

  const reload = useCallback(
    async (signal?: AbortSignal) => {
      const r = await fetchAdminGitSource(sourceId, signal)
      if (!signal?.aborted) setRow(r)
    },
    [sourceId]
  )

  const { syncing, start: watchSync } = useSyncWatch({
    load: (signal) => fetchAdminGitSource(sourceId, signal),
    onFinished: (r) => setRow(r),
    onGiveUp: () =>
      setNotice('No result from the sync yet. Reload this page later to see how it ended.')
  })
  // Read just before a sync is queued: the row on screen may be older than the
  // last sync, which would then pass for the new one.
  const lastSyncedAt = async () => (await fetchAdminGitSource(sourceId)).lastSyncedAt

  useEffect(() => {
    const ctrl = new AbortController()
    Promise.all([reload(ctrl.signal), fetchTeams(ctrl.signal), fetchProducts(ctrl.signal)]).then(
      ([, t, p]) => {
        if (ctrl.signal.aborted) return
        setTeams(t)
        setProducts(p)
      },
      (err) => {
        if (!ctrl.signal.aborted) setError(explain(err))
      }
    )
    return () => ctrl.abort()
  }, [reload])

  if (!row) return <DetailPageLoading backTo={LIST} backLabel="Git repos" error={error} />

  /** Run a change, then show the row as the server now has it. */
  const change = (label: string, fn: () => Promise<unknown>) =>
    withBusy(async () => {
      await fn()
      await reload()
    }, label)
  /** Ask first, then run a change. */
  const confirmed = (
    label: string,
    ask: { title: string; message: string; confirmLabel: string },
    fn: () => Promise<unknown>
  ) =>
    withBusy(async () => {
      if (!(await confirm({ ...ask, danger: true }))) return
      await fn()
      await reload()
    }, label)

  const steps = nextSteps(row)
  const usesSharedToken =
    row.readStrategy === 'shared_bearer' ||
    row.writeStrategy === 'shared_bearer' ||
    row.sharedCredentialConfigured

  return (
    <>
      <DetailPage
        backTo={LIST}
        backLabel="Git repos"
        title={row.displayName}
        badges={
          <Badge color={row.enabled ? 'green' : 'gray'} variant="light">
            {row.enabled ? 'enabled' : 'disabled'}
          </Badge>
        }
        subtitle={
          <>
            <code>{row.slug}</code> · {PROVIDER_LABELS[row.provider]} · {repoLabel(row)}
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
            {notice && (
              <Alert
                color="blue"
                variant="light"
                radius="sm"
                mb="md"
                withCloseButton
                onClose={() => setNotice(null)}
              >
                {notice}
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
                {steps.length > 0 && (
                  <Alert color="yellow" variant="light" radius="sm" title="Still to do">
                    <Stack gap={4}>
                      {steps.map((s) => (
                        <Text fz="sm" key={s}>
                          {s}
                        </Text>
                      ))}
                    </Stack>
                  </Alert>
                )}
                <SyncStatusSection
                  row={row}
                  busy={busy}
                  syncing={syncing}
                  onSyncNow={() =>
                    withBusy(async () => {
                      const before = await lastSyncedAt()
                      await adminSyncGitSource(sourceId)
                      setNotice(null)
                      watchSync(before)
                    }, 'Sync')
                  }
                />
                <Section title="At a glance">
                  <Stack gap={4}>
                    <KV w={120} k="Repository" v={`${PROVIDER_LABELS[row.provider]} · ${repoLabel(row)}`} />
                    <KV w={120} k="Branch" v={row.branch || "the repository's default"} />
                    <KV w={120} k="Folder" v={row.pathPrefix || 'the whole repository'} />
                    <KV w={120} k="Docs mirrored" v={row.docCount} />
                    <KV w={120} k="Read with" v={strategyLabel(row.readStrategy)} />
                    <KV w={120} k="Changes sent as" v={strategyLabel(row.writeStrategy)} />
                  </Stack>
                </Section>
              </>
            )
          },
          {
            value: 'setup',
            label: 'Setup',
            content: (
              <>
                <SetupForm
                  row={row}
                  products={products}
                  busy={busy}
                  onSave={(patch) => change('Save', () => adminPatchGitSource(sourceId, patch))}
                />
                <Section title="Delete">
                  <Stack gap="xs">
                    <Text fz="sm">
                      Stops mirroring this repository. The docs already mirrored stay as ordinary
                      docs, without their link to git.
                    </Text>
                    <Group>
                      <Button
                        variant="default"
                        color="red"
                        disabled={busy}
                        onClick={() =>
                          withBusy(async () => {
                            const ok = await confirm({
                              title: 'Delete git source?',
                              message: `Delete "${row.displayName}"? Mirrored docs stay as ordinary docs, but lose their link to git.`,
                              confirmLabel: 'Delete',
                              danger: true
                            })
                            if (!ok) return
                            await adminDeleteGitSource(sourceId)
                            nav(LIST)
                          }, 'Delete')
                        }
                      >
                        Delete this git source…
                      </Button>
                    </Group>
                  </Stack>
                </Section>
              </>
            )
          },
          {
            value: 'credentials',
            label: 'Credentials',
            content: (
              <>
                <Group justify="space-between" align="center" wrap="nowrap">
                  <Text fz="sm" c="dimmed">
                    Tokens and the sign-in app are shared by every repository on this connection.
                  </Text>
                  <Button size="xs" variant="light" onClick={() => setAddRepoOpen(true)}>
                    + Add a repository to it
                  </Button>
                </Group>
                <CredentialsForm
                  row={row}
                  busy={busy}
                  onSave={(patch) => change('Save', () => adminPatchGitSource(sourceId, patch))}
                />
                {usesSharedToken && (
                  <SharedTokenSection
                    row={row}
                    busy={busy}
                    onSetToken={(token) =>
                      withBusy(async () => {
                        const before = await lastSyncedAt()
                        await adminPutGitSharedCredential(sourceId, { token })
                        // The server starts a sync with the new token.
                        if (row.enabled && row.readStrategy === 'shared_bearer') watchSync(before)
                        await reload()
                      }, 'Save token')
                    }
                    onClearToken={() =>
                      confirmed(
                        'Clear token',
                        {
                          title: 'Clear token?',
                          message: `Clear the shared token for "${row.displayName}"?`,
                          confirmLabel: 'Clear'
                        },
                        () => adminDeleteGitSharedCredential(sourceId)
                      )
                    }
                  />
                )}
                <OAuthSection
                  row={row}
                  busy={busy}
                  onSave={(cfg) => change('Save app', () => adminPutGitSourceOAuth(sourceId, cfg))}
                  onClear={() =>
                    confirmed(
                      'Remove app',
                      {
                        title: 'Remove the sign-in app?',
                        message: `Remove the sign-in app for "${row.displayName}"? People go back to pasting a token.`,
                        confirmLabel: 'Remove'
                      },
                      () => adminDeleteGitSourceOAuth(sourceId)
                    )
                  }
                  onDisconnect={() =>
                    confirmed(
                      'Disconnect',
                      {
                        title: 'Disconnect?',
                        message: `Remove your own sign-in for "${row.displayName}"? You can connect again afterwards.`,
                        confirmLabel: 'Disconnect'
                      },
                      () => deleteGitUserCredential(sourceId)
                    )
                  }
                />
                {row.readStrategy !== 'shared_bearer' && (
                  <ScheduledSyncSection
                    row={row}
                    busy={busy}
                    onUseMyIdentity={() =>
                      change('Enable scheduled sync', () => adminPutGitSyncIdentity(sourceId))
                    }
                    onClearIdentity={() =>
                      change('Stop scheduled sync', () => adminDeleteGitSyncIdentity(sourceId))
                    }
                  />
                )}
              </>
            )
          },
          {
            value: 'access',
            label: 'Access',
            content: (
              <VisibilitySection
                row={row}
                teams={teams}
                products={products}
                busy={busy}
                onSave={(rules) =>
                  change('Save access', () => adminPutGitSourceVisibility(sourceId, { rules }))
                }
              />
            )
          }
        ]}
      />

      {addRepoOpen && (
        <CreateGitSourceModal
          products={products}
          attachTo={{
            connectionId: row.connectionId,
            provider: row.provider,
            displayName: row.displayName
          }}
          onClose={() => setAddRepoOpen(false)}
          onCreated={(id) => {
            setAddRepoOpen(false)
            nav(`${LIST}/${encodeURIComponent(id)}`)
          }}
        />
      )}
    </>
  )
}
