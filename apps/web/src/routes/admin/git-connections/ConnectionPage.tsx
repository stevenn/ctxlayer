import { useCallback, useEffect, useState } from 'react'
import { Alert, Badge, Button, Group, Stack, Text, TextInput } from '@mantine/core'
import { Link, useNavigate, useParams } from 'react-router-dom'
import type {
  AdminGitConnectionRow,
  GitDiscoverResponse,
  GitRepoRef,
  ProductRef,
  TeamRef
} from '@ctxlayer/shared'
import { KV } from '../../../components/admin-bits'
import { DetailPage, DetailPageLoading } from '../../../components/detail-page'
import {
  adminAcknowledgeGitRepos,
  adminAddGitRepos,
  adminDeleteGitConnection,
  adminDeleteGitConnectionOAuth,
  adminDiscoverGitRepos,
  adminDeleteGitSharedCredential,
  adminPatchGitConnection,
  adminPutGitConnectionOAuth,
  adminPutGitConnectionVisibility,
  adminPutGitSharedCredential,
  deleteGitUserCredential,
  fetchAdminGitConnection,
  fetchProducts,
  fetchTeams
} from '../../../lib/api'
import { useDialogs } from '../../../lib/dialogs'
import { useBusyAction } from '../../../lib/use-busy'
import { useOAuthFlashBanner } from '../../../lib/use-oauth-banner'
import { CreateGitSourceModal } from '../git-sources/CreateGitSourceModal'
import { PROVIDER_LABELS, Section, explain, strategyLabel } from '../git-sources/helpers'
import { DiscoverySection, NewReposSection, testResultText } from './DiscoverySection'
import { OAuthSection } from './OAuthSection'
import { RepoPickerModal } from './RepoPickerModal'
import { SharedTokenSection } from './SharedTokenSection'
import { StrategiesForm } from './StrategiesForm'
import { VisibilitySection } from './VisibilitySection'

const LIST = '/app/admin/git-sources'
const repoPath = (id: string) => `${LIST}/${encodeURIComponent(id)}`

/** What still has to happen before this connection's repositories can sync. */
export function nextSteps(row: AdminGitConnectionRow): string[] {
  const steps: string[] = []
  if (row.repos.length === 0) {
    steps.push(
      row.readStrategy === 'shared_bearer'
        ? 'Add a repository: pick from a list once the shared token is set, or add one by address.'
        : 'Add the first repository by address. Signing in yourself and picking from a list work once there is one.'
    )
  }
  const usesShared = row.readStrategy === 'shared_bearer' || row.writeStrategy === 'shared_bearer'
  if (usesShared && !row.sharedCredentialConfigured) {
    steps.push('Set the shared token on the Sign-in tab — it is what reads the repositories.')
  }
  const usesOauth = row.readStrategy === 'user_oauth' || row.writeStrategy === 'user_oauth'
  if (usesOauth && !row.oauth) {
    steps.push('Register a sign-in app on the Sign-in tab, so people can connect.')
  }
  if (row.readStrategy !== 'shared_bearer' && row.repos.some((r) => r.enabled && !r.syncAsUser)) {
    steps.push(
      'Some repositories have no scheduled check: open each one and choose whose connection it runs with.'
    )
  }
  return steps
}

/**
 * One git connection on its own page: `/app/admin/git-connections/:id`. A
 * connection is a provider host plus how to sign in to it; the repositories
 * under it share that, so it is set up once, here.
 */
export function ConnectionPage() {
  const connectionId = useParams().id ?? ''
  const nav = useNavigate()
  const { confirm } = useDialogs()
  const [row, setRow] = useState<AdminGitConnectionRow | null>(null)
  const [teams, setTeams] = useState<TeamRef[] | null>(null)
  const [products, setProducts] = useState<ProductRef[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [addRepoOpen, setAddRepoOpen] = useState(false)
  const [pickerOpen, setPickerOpen] = useState(false)
  const [tested, setTested] = useState<GitDiscoverResponse | null>(null)
  const { busy, run: withBusy } = useBusyAction({ explain, setError })
  // The sign-in round-trip comes back to this page with a flash on the URL.
  const { banner, clear: clearBanner } = useOAuthFlashBanner('git_oauth')

  const reload = useCallback(
    async (signal?: AbortSignal) => {
      const r = await fetchAdminGitConnection(connectionId, signal)
      if (!signal?.aborted) setRow(r)
    },
    [connectionId]
  )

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

  const personal = row.readStrategy !== 'shared_bearer'
  // A person's token is reached through a repo, so listing waits for the first.
  const cannotListYet = personal && row.repos.length === 0
  const deleteConnection = () =>
    withBusy(async () => {
      const n = row.repos.length
      const ok = await confirm({
        title: 'Delete connection?',
        message:
          n === 0
            ? `Delete "${row.displayName}"? Its token, sign-in app and access rules go with it.`
            : `Delete "${row.displayName}" and its ${n === 1 ? 'repository' : `${n} repositories`}? Tokens, the sign-in app and access rules go with it. Mirrored docs stay as ordinary docs, but lose their link to git.`,
        confirmLabel: 'Delete',
        danger: true
      })
      if (!ok) return
      await adminDeleteGitConnection(connectionId)
      nav(LIST)
    }, 'Delete')
  /** What to say once repositories were added from a list. */
  const addedNotice = (n: number, skipped: number) =>
    `${n === 1 ? '1 repository' : `${n} repositories`} added${skipped ? `, ${skipped} skipped` : ''}. ${
      personal
        ? 'Open each one to choose whose connection its scheduled check runs with.'
        : 'They are syncing now; each one shows the result on its own page.'
    }`
  const addRepos = (repos: GitRepoRef[]) =>
    withBusy(async () => {
      const out = await adminAddGitRepos(connectionId, { repos })
      await reload()
      setNotice(addedNotice(out.added.length, out.skipped.length))
    }, 'Add')
  const testConnection = () =>
    withBusy(async () => {
      setTested(null)
      setTested(await adminDiscoverGitRepos(connectionId))
      await reload()
    }, 'Test connection')

  const steps = nextSteps(row)
  const usesSharedToken =
    row.readStrategy === 'shared_bearer' ||
    row.writeStrategy === 'shared_bearer' ||
    row.sharedCredentialConfigured
  // Per-user credentials are stored per connection but addressed through a repo.
  const viaRepo = row.repos[0]?.id

  return (
    <>
      <DetailPage
        backTo={LIST}
        backLabel="Git repos"
        title={row.displayName}
        badges={
          <Badge color="blue" variant="light">
            connection
          </Badge>
        }
        subtitle={
          <>
            {PROVIDER_LABELS[row.provider]}
            {row.baseUrl ? ` · ${row.baseUrl}` : ''} · {row.repos.length}{' '}
            {row.repos.length === 1 ? 'repository' : 'repositories'}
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
                <NewReposSection
                  row={row}
                  busy={busy}
                  onAdd={addRepos}
                  onDismiss={(repos) =>
                    change('Dismiss', () => adminAcknowledgeGitRepos(connectionId, { repos }))
                  }
                />
                <Section title="At a glance">
                  <Stack gap={4}>
                    <KV w={130} k="Repositories read with" v={strategyLabel(row.readStrategy)} />
                    <KV w={130} k="Changes sent as" v={strategyLabel(row.writeStrategy)} />
                    <KV
                      w={130}
                      k="Who may connect"
                      v={
                        row.visibility.length === 0
                          ? 'Admins only'
                          : `${row.visibility.length} access rule${row.visibility.length === 1 ? '' : 's'}`
                      }
                    />
                  </Stack>
                  <Group mt="sm" gap="sm" align="center">
                    <Button
                      size="xs"
                      variant="default"
                      disabled={busy || cannotListYet}
                      onClick={testConnection}
                    >
                      Test connection
                    </Button>
                    {tested && (
                      <Text fz="sm" c={tested.ok ? 'green' : 'red'} style={{ flex: 1 }}>
                        {testResultText(tested, personal)}
                      </Text>
                    )}
                  </Group>
                </Section>
                <Section title="Repositories on this connection">
                  <RepoTable row={row} />
                  <Group mt="sm">
                    <Button
                      size="xs"
                      variant="light"
                      disabled={cannotListYet}
                      onClick={() => setPickerOpen(true)}
                    >
                      + Pick from a list
                    </Button>
                    <Button size="xs" variant="default" onClick={() => setAddRepoOpen(true)}>
                      Add by address
                    </Button>
                  </Group>
                </Section>
                <DiscoverySection
                  row={row}
                  busy={busy}
                  onSave={(patch) =>
                    change('Save', () => adminPatchGitConnection(connectionId, patch))
                  }
                />
                <NameForm
                  row={row}
                  busy={busy}
                  onSave={(displayName) =>
                    change('Save', () => adminPatchGitConnection(connectionId, { displayName }))
                  }
                />
                <Section title="Delete">
                  <Button
                    size="xs"
                    variant="default"
                    color="red"
                    disabled={busy}
                    onClick={deleteConnection}
                  >
                    Delete this connection…
                  </Button>
                </Section>
              </>
            )
          },
          {
            value: 'sign-in',
            label: 'Sign-in',
            content: (
              <>
                <StrategiesForm
                  row={row}
                  busy={busy}
                  onSave={(patch) =>
                    change('Save', () => adminPatchGitConnection(connectionId, patch))
                  }
                />
                {usesSharedToken && (
                  <SharedTokenSection
                    row={row}
                    busy={busy}
                    onSetToken={(token) =>
                      withBusy(async () => {
                        await adminPutGitSharedCredential(connectionId, { token })
                        await reload()
                        if (row.readStrategy === 'shared_bearer') {
                          setNotice(
                            'Token saved. Its repositories are syncing now; each one shows the result on its own page.'
                          )
                        }
                      }, 'Save token')
                    }
                    onClearToken={() =>
                      confirmed(
                        'Clear token',
                        {
                          title: 'Clear token?',
                          message: `Clear the shared token of "${row.displayName}"? Its repositories stop syncing until a new one is set.`,
                          confirmLabel: 'Clear'
                        },
                        () => adminDeleteGitSharedCredential(connectionId)
                      )
                    }
                  />
                )}
                <OAuthSection
                  row={row}
                  busy={busy}
                  onSave={(cfg) =>
                    change('Save app', () => adminPutGitConnectionOAuth(connectionId, cfg))
                  }
                  onClear={() =>
                    confirmed(
                      'Remove app',
                      {
                        title: 'Remove the sign-in app?',
                        message: `Remove the sign-in app of "${row.displayName}"? People go back to pasting a token.`,
                        confirmLabel: 'Remove'
                      },
                      () => adminDeleteGitConnectionOAuth(connectionId)
                    )
                  }
                  onDisconnect={() =>
                    confirmed(
                      'Disconnect',
                      {
                        title: 'Disconnect?',
                        message: `Remove your own sign-in for "${row.displayName}"? Scheduled checks that run with it stop. You can connect again afterwards.`,
                        confirmLabel: 'Disconnect'
                      },
                      async () => {
                        if (viaRepo) await deleteGitUserCredential(viaRepo)
                      }
                    )
                  }
                />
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
                  change('Save access', () => adminPutGitConnectionVisibility(connectionId, { rules }))
                }
              />
            )
          }
        ]}
      />

      {pickerOpen && (
        <RepoPickerModal
          row={row}
          onClose={() => setPickerOpen(false)}
          onAdded={(out) => {
            setPickerOpen(false)
            setNotice(addedNotice(out.added.length, out.skipped.length))
            void reload()
          }}
        />
      )}
      {addRepoOpen && (
        <CreateGitSourceModal
          products={products}
          attachTo={{ connectionId: row.id, provider: row.provider, displayName: row.displayName }}
          onClose={() => setAddRepoOpen(false)}
          onCreated={(id) => {
            setAddRepoOpen(false)
            nav(repoPath(id))
          }}
        />
      )}
    </>
  )
}

function RepoTable({ row }: { row: AdminGitConnectionRow }) {
  const personal = row.readStrategy !== 'shared_bearer'
  if (row.repos.length === 0) {
    return (
      <Text fz="sm" c="dimmed">
        No repositories yet.
      </Text>
    )
  }
  return (
    <table className="data-table">
      <thead>
        <tr>
          <th>Repository</th>
          <th>Last sync</th>
          {personal && <th>Scheduled check runs as</th>}
          <th>Enabled</th>
        </tr>
      </thead>
      <tbody>
        {row.repos.map((r) => (
          <tr key={r.id}>
            <td>
              <Link to={repoPath(r.id)} style={{ fontWeight: 500 }}>
                {r.displayName}
              </Link>
              {/* Own line, unbroken: the table scrolls sideways on a phone. */}
              <code style={{ display: 'block', fontSize: 12, whiteSpace: 'nowrap' }}>
                {[r.owner, r.project, r.repo].filter(Boolean).join('/')}
              </code>
            </td>
            <td className="text-muted">
              {r.lastSyncedAt
                ? `${new Date(r.lastSyncedAt * 1000).toLocaleString()} · ${r.lastSyncStatus ?? ''}`
                : 'never'}
            </td>
            {personal && <td className="text-muted">{r.syncAsUser?.email ?? 'nobody (off)'}</td>}
            <td>
              <Badge color={r.enabled ? 'green' : 'gray'} variant="light">
                {r.enabled ? 'enabled' : 'disabled'}
              </Badge>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

function NameForm({
  row,
  busy,
  onSave
}: {
  row: AdminGitConnectionRow
  busy: boolean
  onSave: (displayName: string) => void
}) {
  const [name, setName] = useState(row.displayName)
  useEffect(() => setName(row.displayName), [row.displayName])
  const dirty = name.trim() !== '' && name.trim() !== row.displayName
  return (
    <Section title="Name">
      <Group align="flex-end" gap="xs">
        <TextInput
          style={{ flex: 1 }}
          aria-label="Connection name"
          description="A connection starts out named after its first repository. Name it after the account or organization it signs in to."
          value={name}
          onChange={(e) => setName(e.currentTarget.value)}
        />
        <Button variant="default" disabled={!dirty || busy} onClick={() => onSave(name.trim())}>
          Rename
        </Button>
      </Group>
    </Section>
  )
}
