import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { Link, useParams } from 'react-router-dom'
import { Alert, Button, Group, Stack, Text, Title } from '@mantine/core'
import type { DocContent, SkillDetail, SkillLintFinding } from '@ctxlayer/shared'
import {
  fetchMe,
  fetchSkill,
  fetchSkillContent,
  fetchSkillRevisionContent,
  fetchSkillRevisions,
  putSkillContent,
  restoreSkillRevision,
  skillExportUrl
} from '../../lib/api'
import { explain as explainBase } from '../../lib/explain'
import {
  BlockNoteEditor,
  type BlockNoteEditorHandle
} from '../../components/editor/blocknote-editor'
import {
  LeaveGuard,
  SAVE_IDLE_MS,
  SaveControls,
  type SaveState
} from '../../components/editor/save-controls'
import { RevisionHistoryButton } from '../../components/editor/revision-history'
import { useDialogs } from '../../lib/dialogs'
import { useLoad } from '../../lib/use-load'
import { LifecycleBadge } from './badges'
import { useLifecycleControl } from './LifecycleControl'
import { Loading } from '../../components/page-state'

// Hard ceiling on a single save request so a hung connection can't leave
// the editor stuck "saving…" forever — the abort surfaces as an error.
const SAVE_TIMEOUT_MS = 15_000

/**
 * Per-skill body editor. Shared by the user area (/app/skills) and the
 * admin list (/app/admin/skills) — the caller passes `basePath`/`homeLabel`
 * for the breadcrumb + back link. Simpler than docs-editor.tsx:
 *   - owner-or-admin write (backend-authorized); no Yjs / WS collab, just a
 *     single-writer REST PUT on debounce
 *   - no folder / lock
 *   - metadata (title, description, attachments) lives on the skill's page (SkillPage);
 *     this page is body-focused
 *   - every save lands on the WORKING copy; the org only gets it once it is
 *     published (the header's publish control), so autosave is always safe
 *   - a reader who can't write the skill gets its published copy, read-only
 */
export function SkillEditor({
  basePath = '/app/skills',
  homeLabel = 'Skills'
}: {
  basePath?: string
  homeLabel?: string
} = {}) {
  const { id } = useParams<{ id: string }>()
  const skillId = id ?? ''
  const editorRef = useRef<BlockNoteEditorHandle>(null)
  const [detail, setDetail] = useState<SkillDetail | null>(null)
  const [initialBlocks, setInitialBlocks] = useState<unknown[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [saveState, setSaveState] = useState<SaveState>({ kind: 'idle' })
  const [dirty, setDirty] = useState(false)
  const [lintFindings, setLintFindings] = useState<SkillLintFinding[]>([])
  const dirtyRef = useRef(false)
  const idleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  // Content of the last explicit save (or the doc as loaded). "Discard"
  // reverts to this; autosave does NOT advance it.
  const baselineRef = useRef<unknown[]>([])

  useEffect(() => {
    const ctrl = new AbortController()
    Promise.all([fetchSkill(skillId, ctrl.signal), fetchSkillContent(skillId, ctrl.signal)])
      .then(([d, content]) => {
        if (ctrl.signal.aborted) return
        setDetail(d)
        setInitialBlocks(content.blocks)
        baselineRef.current = content.blocks
      })
      .catch((err) => {
        if (!ctrl.signal.aborted) setError(explain(err))
      })
    return () => ctrl.abort()
  }, [skillId])

  const refreshDetail = useCallback(async () => {
    const fresh = await fetchSkill(skillId).catch(() => null)
    if (fresh) setDetail(fresh)
  }, [skillId])

  // The single save path. `explicit` distinguishes a user Save/Discard
  // (clears the dirty state + advances the discard baseline, badge ->
  // "saved") from a background autosave (badge -> "autosaved", nav guard
  // stays armed). Returns true on success so the leave-guard can proceed.
  const doSave = useCallback(
    async (explicit: boolean): Promise<boolean> => {
      if (!editorRef.current) return false
      const blocks = editorRef.current.getBlocks()
      setSaveState({ kind: 'saving' })
      try {
        const res = await putSkillContent(skillId, { blocks }, {
          explicit,
          signal: AbortSignal.timeout(SAVE_TIMEOUT_MS)
        })
        if (explicit) {
          baselineRef.current = blocks
          dirtyRef.current = false
          setDirty(false)
          setSaveState({ kind: 'saved' })
        } else if (dirtyRef.current) {
          setSaveState({ kind: 'autosaved' })
        }
        setLintFindings(res.lintFindings)
        // A save on a live skill turns into "unpublished changes" — refresh
        // the detail so the header says so.
        void refreshDetail()
        return true
      } catch (err) {
        // Re-flag dirty so the next idle attempt retries.
        dirtyRef.current = true
        setSaveState({ kind: 'error', message: explain(err) })
        return false
      }
    },
    [skillId, refreshDetail]
  )

  // Stable explicit-save wrapper for the Save button + leave guard.
  const saveExplicit = useCallback(() => doSave(true), [doSave])

  const discard = useCallback(async (): Promise<boolean> => {
    try {
      editorRef.current?.replaceBlocks(baselineRef.current)
    } catch (err) {
      // A failed revert must surface as an error, not throw — the leave
      // guard awaits this boolean and would otherwise hang open with no
      // feedback (and the inline Discard button would silently no-op).
      setSaveState({ kind: 'error', message: explain(err) })
      return false
    }
    return doSave(true)
  }, [doSave])

  // Restore: the server already wrote a new revision + snapshot. The skill
  // editor is single-writer REST (no Yjs), so we just push the restored
  // blocks into the editor view and advance the Discard baseline so the
  // change isn't flagged unsaved. A reload would also work here, but
  // replaceBlocks keeps the page state intact and matches the doc editor.
  const restoreFromHistory = useCallback((content: DocContent) => {
    try {
      editorRef.current?.replaceBlocks(content.blocks)
      baselineRef.current = content.blocks
      dirtyRef.current = false
      setDirty(false)
      setSaveState({ kind: 'saved' })
    } catch (err) {
      setSaveState({ kind: 'error', message: explain(err) })
    }
  }, [])

  const scheduleSave = useCallback(() => {
    if (idleTimerRef.current) clearTimeout(idleTimerRef.current)
    idleTimerRef.current = setTimeout(() => {
      if (dirtyRef.current) void doSave(false)
    }, SAVE_IDLE_MS)
  }, [doSave])

  // Flush on unmount so a quick edit-then-navigate doesn't lose work.
  useEffect(
    () => () => {
      if (idleTimerRef.current) clearTimeout(idleTimerRef.current)
      if (dirtyRef.current) void doSave(false)
    },
    [doSave]
  )

  const onChange = useCallback(() => {
    dirtyRef.current = true
    setDirty(true)
    // Dedupe so a burst of keystrokes doesn't re-render once already dirty.
    setSaveState((prev) => (prev.kind === 'dirty' ? prev : { kind: 'dirty' }))
    scheduleSave()
  }, [scheduleSave])

  if (error) {
    return (
      <Alert color="red" variant="light" radius="sm">
        {error}
      </Alert>
    )
  }

  if (!detail || initialBlocks === null) {
    return <Loading />
  }

  return (
    <LoadedEditor
      detail={detail}
      header={(lifecycle) => (
        <>
      <Group justify="space-between" align="center">
        <div>
          <Text fz="xs" c="dimmed">
            <Link to={basePath} style={{ color: 'inherit' }}>
              {homeLabel}
            </Link>
            {' / '}
            <code style={{ fontSize: 11 }}>{detail.slug}</code>
          </Text>
          <Group gap="xs" align="center">
            <Title order={2}>
              {detail.title}
            </Title>
            <LifecycleBadge skill={detail} />
          </Group>
          <Text fz="sm" c="dimmed">
            {detail.description}
          </Text>
        </div>
        <Group gap="xs">
          {detail.canWrite && (
            <>
              <SaveControls
                state={saveState}
                dirty={dirty}
                onSave={saveExplicit}
                onDiscard={discard}
              />
              <RevisionHistoryButton
                title={detail.title}
                list={() => fetchSkillRevisions(skillId)}
                fetchContent={(revId) => fetchSkillRevisionContent(skillId, revId)}
                restore={(revId) => restoreSkillRevision(skillId, { revisionId: revId })}
                onRestored={(content) => {
                  restoreFromHistory(content)
                  void refreshDetail()
                }}
              />
            </>
          )}
          {lifecycle.buttons}
          <Button
            size="xs"
            variant="default"
            component="a"
            href={skillExportUrl(skillId)}
            download={`${detail.slug}.SKILL.md`}
          >
            Download
          </Button>
          <Button
            size="xs"
            variant="default"
            component={Link}
            to={`${basePath}/${encodeURIComponent(skillId)}`}
          >
            Details
          </Button>
        </Group>
      </Group>

      {lifecycle.notices}
      {!detail.canWrite && (
        <Alert color="gray" variant="light" radius="sm">
          Read-only — this is the published version. Only its author and admins can edit it.
        </Alert>
      )}
        </>
      )}
      // Publishing copies the SAVED working copy, so flush the editor first.
      beforePublish={() => (dirtyRef.current ? doSave(true) : Promise.resolve(true))}
      onChanged={refreshDetail}
    >
      {lintFindings.length > 0 && (
        <Alert color="yellow" variant="light" radius="sm">
          <div style={{ fontWeight: 500, marginBottom: 4 }}>
            ⚠ Tool references worth checking
          </div>
          <ul style={{ margin: 0, paddingLeft: 18 }}>
            {lintFindings.map((f, i) => (
              <li key={i} style={{ fontSize: 12 }}>
                <code>{f.reference}</code> — {lintText(f)}
              </li>
            ))}
          </ul>
          <div style={{ fontSize: 11, opacity: 0.7, marginTop: 4 }}>
            Warning only — your save succeeded.
          </div>
        </Alert>
      )}

      <div
        style={{
          flex: 1,
          minHeight: 0,
          border: '1px solid var(--border)',
          borderRadius: 'var(--radius-sm)',
          overflow: 'auto'
        }}
      >
        <BlockNoteEditor
          ref={editorRef}
          initialBlocks={initialBlocks}
          editable={detail.canWrite}
          onChange={onChange}
        />
      </div>

      <LeaveGuard dirty={dirty} onSave={saveExplicit} onDiscard={discard} />
    </LoadedEditor>
  )
}

/**
 * The page frame once the skill has loaded. Split out so the lifecycle
 * control's hook (which needs a non-null `detail`) is not called
 * conditionally; the header is a render prop because it lays out both the
 * control's buttons and its notices.
 */
function LoadedEditor({
  detail,
  header,
  beforePublish,
  onChanged,
  children
}: {
  detail: SkillDetail
  header: (lifecycle: { buttons: ReactNode; notices: ReactNode }) => ReactNode
  beforePublish: () => Promise<boolean>
  onChanged: () => Promise<void>
  children: ReactNode
}) {
  const { confirm } = useDialogs()
  const { data: me } = useLoad((signal) => fetchMe(signal), [])
  const lifecycle = useLifecycleControl({
    detail,
    isAdmin: me?.role === 'admin',
    confirm,
    onChanged,
    beforePublish
  })
  return (
    <Stack gap="md" style={{ height: '100%' }}>
      {header(lifecycle)}
      {children}
    </Stack>
  )
}

function lintText(f: SkillLintFinding): string {
  if (f.kind === 'mangled_reference') {
    return `works here, but write the tool's own name (${f.toolName}) so the skill survives a renamed upstream`
  }
  if (f.kind === 'unknown_upstream') return `no tool list is cached for ${f.upstreamSlug} yet`
  return `not a tool you can reach on ${f.upstreamSlug}`
}

// ----- helpers -----------------------------------------------------------

function explain(err: unknown): string {
  return explainBase(err, {
    403: "You don't have permission to edit this skill.",
    404: 'Skill not found.',
    413: 'Body too large.',
    400: 'Server rejected the body.'
  })
}
