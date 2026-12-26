import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import {
  Alert,
  Button,
  CloseButton,
  Group,
  Menu,
  Stack,
  Text,
  TextInput,
  Title,
  Tooltip
} from '@mantine/core'
import type { DocSummary } from '@ctxlayer/shared'
import {
  adminReindexAllDocs,
  deleteFolder,
  fetchDocs,
  fetchMe,
  patchDoc,
  renameFolder
} from '../../lib/api'
import { useDialogs } from '../../lib/dialogs'
import { BlankDocModal } from './BlankDocModal'
import { DocTree } from './DocTree'
import { DocPreview } from './DocPreview'
import { buildTree, EMPTY_DOCS, explain, filterDocs, groupCodeDocsByRepo, isGitDoc } from './helpers'
import { useTreeExpansion } from './useTreeExpansion'
import { Loading } from '../../components/page-state'

// ImportDocModal instantiates a headless BlockNote editor just to parse
// markdown → blocks, which would drag the whole editor stack into this
// route's chunk. Lazy-load it at the modal-open site instead so the
// chunk is only fetched when someone actually clicks "Import markdown…".
const ImportDocModal = lazy(() =>
  import('./ImportDocModal').then((m) => ({ default: m.ImportDocModal }))
)
const BundleImportModal = lazy(() =>
  import('./BundleImportModal').then((m) => ({ default: m.BundleImportModal }))
)
const BundleExportModal = lazy(() =>
  import('./BundleExportModal').then((m) => ({ default: m.BundleExportModal }))
)

type Status =
  | { kind: 'loading' }
  | { kind: 'ready'; docs: DocSummary[] }
  | { kind: 'error'; message: string }

export function DocsWorkspace() {
  const nav = useNavigate()
  // The :id segment (when present) is the doc shown in the preview pane.
  // Bare /app/docs has no id → empty preview. Opening a doc navigates to
  // /app/docs/:id (in-place preview); editing is the separate /edit route.
  const { id: previewId } = useParams<{ id: string }>()
  const dialogs = useDialogs()
  const [status, setStatus] = useState<Status>({ kind: 'loading' })
  const [createOpen, setCreateOpen] = useState(false)
  const [importOpen, setImportOpen] = useState(false)
  const [bundleImportOpen, setBundleImportOpen] = useState(false)
  const [bundleExportOpen, setBundleExportOpen] = useState(false)
  // Client-side filter over the tree, on title / slug / folder / people.
  // RAG search lives behind the hero box (semantic) — this bar is "find a
  // doc I know exists".
  const [query, setQuery] = useState('')
  // The Home folder last opened or browsed: where a new doc goes by default.
  const [homeFolder, setHomeFolder] = useState<string | null>(null)
  const expansion = useTreeExpansion()
  const [isAdmin, setIsAdmin] = useState(false)
  const [reindexing, setReindexing] = useState(false)

  useEffect(() => {
    const ctrl = new AbortController()
    fetchMe(ctrl.signal).then(
      (me) => !ctrl.signal.aborted && setIsAdmin(me.role === 'admin'),
      () => {
        /* non-admin / unauthenticated — just hide the admin action */
      }
    )
    return () => ctrl.abort()
  }, [])

  async function onReindexAll() {
    setReindexing(true)
    try {
      const { queued } = await adminReindexAllDocs()
      await dialogs.alert({
        title: 'Reindex queued',
        message: `Queued ${queued} item${queued === 1 ? '' : 's'} for reindexing. Search will catch up over the next minute or two.`
      })
    } catch (err) {
      await dialogs.alert({ title: 'Reindex failed', message: explain(err) })
    } finally {
      setReindexing(false)
    }
  }

  const reload = useCallback((signal?: AbortSignal) => {
    setStatus({ kind: 'loading' })
    fetchDocs(signal).then(
      (docs) => {
        if (!signal?.aborted) setStatus({ kind: 'ready', docs })
      },
      (err) => {
        if (signal?.aborted) return
        setStatus({ kind: 'error', message: explain(err) })
      }
    )
  }, [])

  useEffect(() => {
    const ctrl = new AbortController()
    reload(ctrl.signal)
    return () => ctrl.abort()
  }, [reload])

  // Split docs by origin and derive each folder tree client-side: every folder
  // holds at least one doc, so the docs list is a complete source. The quick
  // filter narrows the trees to the docs that match.
  const docs = status.kind === 'ready' ? status.docs : EMPTY_DOCS
  const filtering = query.trim() !== ''
  const matches = useMemo(() => filterDocs(docs, query), [docs, query])
  const homeTree = useMemo(
    () =>
      buildTree(
        matches.filter((d) => !isGitDoc(d)),
        'Home'
      ),
    [matches]
  )
  const repos = useMemo(() => groupCodeDocsByRepo(matches), [matches])

  // Open the tree down to the previewed doc — once per id, so a deep link (or
  // a pick from the filtered tree) shows where the doc lives, but a folder the
  // operator closes afterwards stays closed.
  const syncedRef = useRef<string | null>(null)
  const { reveal } = expansion
  useEffect(() => {
    if (!previewId) {
      syncedRef.current = null
      return
    }
    if (syncedRef.current === previewId) return
    const d = docs.find((x) => x.id === previewId)
    if (!d) return // docs not loaded yet — retry when they arrive
    syncedRef.current = previewId
    setHomeFolder(isGitDoc(d) ? null : d.folder)
    reveal(d)
  }, [previewId, docs, reveal])

  async function onRenameFolder(oldPath: string) {
    const next = await dialogs.prompt({
      title: 'Rename folder',
      message: `Rename "${oldPath}" to:`,
      defaultValue: oldPath,
      confirmLabel: 'Rename'
    })
    if (!next || next === oldPath) return
    try {
      const { moved } = await renameFolder({ oldPath, newPath: next })
      await dialogs.alert({
        title: 'Folder renamed',
        message: `Moved ${moved} doc${moved === 1 ? '' : 's'}.`
      })
      if (homeFolder === oldPath || homeFolder?.startsWith(`${oldPath}/`)) {
        setHomeFolder(next + homeFolder.slice(oldPath.length))
      }
      syncedRef.current = null // show the open doc at its new path
      reload()
    } catch (err) {
      await dialogs.alert({ title: 'Rename failed', message: explain(err) })
    }
  }

  async function onMoveDoc(doc: DocSummary) {
    const next = await dialogs.prompt({
      title: 'Move doc',
      message: `Move "${doc.title}" to a folder path (e.g. /specs/api) or leave blank for Root.`,
      defaultValue: doc.folder ?? '',
      placeholder: '/specs/api',
      confirmLabel: 'Move'
    })
    if (next === null) return
    const target = next.trim() === '' ? null : next.trim()
    if (target === doc.folder) return
    try {
      await patchDoc(doc.id, { folder: target })
      if (doc.id === previewId) syncedRef.current = null // show it at its new path
      reload()
    } catch (err) {
      await dialogs.alert({ title: 'Move failed', message: explain(err) })
    }
  }

  async function onDeleteFolder(path: string, descendantDocCount: number) {
    if (descendantDocCount > 0) {
      await dialogs.alert({
        title: 'Folder not empty',
        message: `This folder has ${descendantDocCount} doc${descendantDocCount === 1 ? '' : 's'} (counting sub-folders). Move or delete them first.`
      })
      return
    }
    const ok = await dialogs.confirm({
      title: 'Delete folder',
      message: `Delete empty folder "${path}"?`,
      confirmLabel: 'Delete',
      danger: true
    })
    if (!ok) return
    try {
      await deleteFolder(path)
      if (homeFolder === path) setHomeFolder(null)
      reload()
    } catch (err) {
      await dialogs.alert({ title: 'Delete failed', message: explain(err) })
    }
  }

  const treeProps = {
    activeId: previewId,
    expansion,
    filtering,
    onOpenDoc: (id: string) => nav(`/app/docs/${id}`),
    onSelectFolder: (sourceId: string | null, path: string | null) =>
      setHomeFolder(sourceId === null ? path : null)
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }}>
      <Group justify="space-between" align="flex-start" mb="sm" gap="md">
        <div>
          <Title order={2} style={{ whiteSpace: 'nowrap' }}>
            Context Library
          </Title>
          <Text c="dimmed" fz="sm">
            A collection of documentation and skills — locally managed or pulled from git sources.
          </Text>
        </div>
        <Group gap="xs">
          {isAdmin && (
            <Tooltip label="Rebuild the search index for every doc" withArrow>
              <Button variant="default" onClick={onReindexAll} loading={reindexing}>
                Reindex search
              </Button>
            </Tooltip>
          )}
          <Menu shadow="md" position="bottom-end" withinPortal>
            <Menu.Target>
              <Button>+ New doc</Button>
            </Menu.Target>
            <Menu.Dropdown>
              <Menu.Item onClick={() => setCreateOpen(true)}>Blank doc</Menu.Item>
              <Menu.Item onClick={() => setImportOpen(true)}>Import markdown…</Menu.Item>
              <Menu.Divider />
              <Menu.Item onClick={() => setBundleImportOpen(true)}>Import OKF bundle…</Menu.Item>
              <Menu.Item onClick={() => setBundleExportOpen(true)}>Export OKF bundle…</Menu.Item>
            </Menu.Dropdown>
          </Menu>
        </Group>
      </Group>

      {status.kind === 'loading' && <Loading />}

      {status.kind === 'error' && (
        <Stack gap="xs">
          <Alert color="red" variant="light" radius="sm">
            {status.message}
          </Alert>
          <Button variant="default" onClick={() => reload()} w={120}>
            Retry
          </Button>
        </Stack>
      )}

      {status.kind === 'ready' && status.docs.length === 0 && (
        <Text c="dimmed">
          No docs yet. Click <strong>+ New doc</strong> to create the first one.
        </Text>
      )}

      {status.kind === 'ready' && status.docs.length > 0 && (
        <div className="doc-library">
          {/* The filter stays put; only the tree below it scrolls. */}
          <aside className="doc-library-folders">
            <TextInput
              placeholder="Quick filter by title, folder, creator…"
              value={query}
              onChange={(e) => setQuery(e.currentTarget.value)}
              size="xs"
              aria-label="Quick filter docs"
              rightSectionPointerEvents="all"
              rightSection={
                query ? (
                  <CloseButton
                    size="xs"
                    aria-label="Clear filter"
                    onClick={() => setQuery('')}
                  />
                ) : null
              }
            />
            <div className="doc-tree">
              {matches.length === 0 && (
                <Text c="dimmed" fz="sm" p={8}>
                  No docs match "{query}".
                </Text>
              )}
              {(homeTree.descendantDocCount > 0 || !filtering) && (
                <DocTree
                  node={homeTree}
                  sourceId={null}
                  onMoveDoc={onMoveDoc}
                  onRenameFolder={onRenameFolder}
                  onDeleteFolder={onDeleteFolder}
                  {...treeProps}
                />
              )}
              {repos.length > 0 && <div className="doc-tree-heading">Code docs</div>}
              {repos.map((r) => (
                <DocTree key={r.sourceId} node={r.tree} sourceId={r.sourceId} {...treeProps} />
              ))}
            </div>
          </aside>
          <section className="doc-preview">
            <DocPreview docId={previewId ?? null} />
          </section>
        </div>
      )}

      {createOpen && (
        <BlankDocModal
          onClose={() => setCreateOpen(false)}
          defaultFolder={homeFolder}
        />
      )}
      {importOpen && (
        <Suspense fallback={null}>
          <ImportDocModal onClose={() => setImportOpen(false)} />
        </Suspense>
      )}
      {bundleImportOpen && (
        <Suspense fallback={null}>
          <BundleImportModal
            onClose={() => setBundleImportOpen(false)}
            onImported={() => reload()}
          />
        </Suspense>
      )}
      {bundleExportOpen && (
        <Suspense fallback={null}>
          <BundleExportModal onClose={() => setBundleExportOpen(false)} />
        </Suspense>
      )}
    </div>
  )
}
