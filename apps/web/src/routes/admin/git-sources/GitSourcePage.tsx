import { useCallback, useEffect, useState } from 'react'
import { Alert, Badge, Button, Group, Stack, Text } from '@mantine/core'
import { Link, useNavigate, useParams } from 'react-router-dom'
import type { AdminGitSourceRow, ProductRef } from '@ctxlayer/shared'
import { KV } from '../../../components/admin-bits'
import { DetailPage, DetailPageLoading } from '../../../components/detail-page'
import {
  adminDeleteGitSource,
  adminDeleteGitSyncIdentity,
  adminPatchGitSource,
  adminPutGitSyncIdentity,
  adminSyncGitSource,
  fetchAdminGitSource,
  fetchProducts
} from '../../../lib/api'
import { useDialogs } from '../../../lib/dialogs'
import { useBusyAction } from '../../../lib/use-busy'
import { useOAuthFlashBanner } from '../../../lib/use-oauth-banner'
import { PROVIDER_LABELS, Section, explain, repoLabel, strategyLabel } from './helpers'
import { SetupForm } from './SetupForm'
import { ScheduledSyncSection, SyncStatusSection } from './SyncSection'
import { useSyncWatch } from './use-sync-watch'

const LIST = '/app/admin/git-sources'

/** What still has to happen before this repository syncs by itself. */
export function nextSteps(row: AdminGitSourceRow): string[] {
  const steps: string[] = []
  if (!row.enabled) steps.push('It is switched off. Turn it on under Setup.')
  const usesShared = row.readStrategy === 'shared_bearer'
  if (usesShared && !row.sharedCredentialConfigured) {
    steps.push('Its connection has no shared token yet — without one nothing can be read.')
  }
  if (row.readStrategy === 'user_oauth' && !row.oauth) {
    steps.push('Its connection has no sign-in app yet, so nobody can connect.')
  }
  if (!usesShared && !row.syncAsUser) {
    steps.push(
      'The scheduled check is off. Choose whose connection it runs with on the Sign-in tab.'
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
  const [products, setProducts] = useState<ProductRef[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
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
    Promise.all([reload(ctrl.signal), fetchProducts(ctrl.signal)]).then(
      ([, p]) => {
        if (!ctrl.signal.aborted) setProducts(p)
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
  const steps = nextSteps(row)
  const connectionPath = `/app/admin/git-connections/${encodeURIComponent(row.connectionId)}`

  return (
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
                    <Text fz="sm">
                      <Link to={`${connectionPath}?tab=sign-in`}>
                        Open the connection {row.connectionName}
                      </Link>
                    </Text>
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
                  <KV
                    w={120}
                    k="Connection"
                    v={<Link to={connectionPath}>{row.connectionName || 'connection'}</Link>}
                  />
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
          value: 'sign-in',
          label: 'Sign-in',
          content: (
            <>
              <Section title="Connection">
                <Stack gap={4}>
                  <Text fz="sm">
                    This repository signs in through the connection{' '}
                    <Link to={connectionPath}>{row.connectionName || 'connection'}</Link>. Tokens,
                    the sign-in app, and who may connect are set there, once for all its
                    repositories.
                  </Text>
                  <KV w={120} k="Read with" v={strategyLabel(row.readStrategy)} />
                  <KV w={120} k="Changes sent as" v={strategyLabel(row.writeStrategy)} />
                  <KV
                    w={120}
                    k="Your account"
                    v={row.currentUserConnected ? 'connected' : 'not connected'}
                  />
                </Stack>
              </Section>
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
        }
      ]}
    />
  )
}
