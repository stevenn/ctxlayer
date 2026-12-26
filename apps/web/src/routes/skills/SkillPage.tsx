import { useCallback, useEffect, useState } from 'react'
import { Alert, Badge, Button, Group, Stack, Text, TextInput, Textarea } from '@mantine/core'
import { Link, useNavigate, useParams } from 'react-router-dom'
import type { SkillDetail } from '@ctxlayer/shared'
import { KV, Section } from '../../components/admin-bits'
import { DetailPage, DetailPageLoading, SaveBar } from '../../components/detail-page'
import { deleteSkill, fetchMe, fetchSkill, patchSkill, skillExportUrl } from '../../lib/api'
import { useDialogs, type ConfirmOpts } from '../../lib/dialogs'
import { useBusyAction } from '../../lib/use-busy'
import { useLoad } from '../../lib/use-load'
import { AttachManager } from './AttachManager'
import { DrafterMetaCard } from './DrafterMetaCard'
import { lifecycleHint, useLifecycleControl } from './LifecycleControl'
import { LifecycleBadge } from './badges'
import { explain } from './helpers'

/**
 * One skill on its own page: `/app/skills/:id` and `/app/admin/skills/:id`
 * (the caller passes `basePath`/`homeLabel`, as for the editor). What the
 * skill is and where it stands live here; its body is written in the
 * full-page editor at `…/:id/edit`.
 */
export function SkillPage({
  basePath = '/app/skills',
  homeLabel = 'Skills',
  admin = false
}: {
  basePath?: string
  homeLabel?: string
  /** The admin route: skip the role lookup, the caller is an admin. */
  admin?: boolean
}) {
  const skillId = useParams().id ?? ''
  const nav = useNavigate()
  const { confirm } = useDialogs()
  // Attaching a skill to an upstream is admin-only — that tab is theirs.
  const { data: me } = useLoad((signal) => fetchMe(signal), [], { onError: () => {} })
  const isAdmin = admin || me?.role === 'admin'
  const [detail, setDetail] = useState<SkillDetail | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [info, setInfo] = useState<string | null>(null)
  const [draftTitle, setDraftTitle] = useState('')
  const [draftDesc, setDraftDesc] = useState('')
  const [draftTrigger, setDraftTrigger] = useState('')

  const load = useCallback(
    async (signal?: AbortSignal) => {
      try {
        const d = await fetchSkill(skillId, signal)
        if (signal?.aborted) return
        setDetail(d)
        setDraftTitle(d.title)
        setDraftDesc(d.description)
        setDraftTrigger(d.triggerText)
      } catch (err) {
        if (!signal?.aborted) setError(explain(err))
      }
    },
    [skillId]
  )

  useEffect(() => {
    const ctrl = new AbortController()
    void load(ctrl.signal)
    return () => ctrl.abort()
  }, [load])

  const { busy, run: withBusy } = useBusyAction({
    explain,
    setError,
    onStart: () => setInfo(null)
  })

  if (!detail) return <DetailPageLoading backTo={basePath} backLabel={homeLabel} error={error} />

  const dirty =
    draftTitle.trim() !== detail.title ||
    draftDesc.trim() !== detail.description ||
    draftTrigger !== detail.triggerText

  const saveMetadata = () =>
    withBusy(async () => {
      const patch: Record<string, string> = {}
      if (draftTitle.trim() && draftTitle !== detail.title) patch.title = draftTitle.trim()
      if (draftDesc.trim() && draftDesc !== detail.description) patch.description = draftDesc.trim()
      if (draftTrigger !== detail.triggerText) patch.triggerText = draftTrigger
      if (Object.keys(patch).length === 0) return
      await patchSkill(skillId, patch)
      setInfo('Saved.')
      await load()
    }, 'Save')

  const remove = () =>
    withBusy(async () => {
      const ok = await confirm({
        title: 'Delete skill?',
        message:
          'Soft-deletes the skill. Body + revisions remain in storage; admins can no longer find it via the SPA.',
        confirmLabel: 'Delete',
        danger: true
      })
      if (!ok) return
      await deleteSkill(skillId)
      nav(basePath)
    }, 'Delete')

  // A reader (not the owner, not an admin) gets a read-only view; so does
  // an author whose metadata is frozen by the review policy.
  const metaReadOnly = !detail.canWrite || !!detail.metadataLocked
  const reloadDetail = () => load()

  return (
    <DetailPage
      backTo={basePath}
      backLabel={homeLabel}
      title={detail.title}
      badges={<LifecycleBadge skill={detail} />}
      subtitle={<code>{detail.slug}</code>}
      actions={
        <>
          <Button
            variant="default"
            component="a"
            href={skillExportUrl(skillId)}
            download={`${detail.slug}.SKILL.md`}
            title="Download as a SKILL.md for Claude Code"
          >
            Download
          </Button>
          <Button component={Link} to={`${basePath}/${encodeURIComponent(skillId)}/edit`}>
            {detail.canWrite ? 'Open editor' : 'Read skill'}
          </Button>
        </>
      }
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
            <DrafterMetaCard meta={detail.drafterMeta} />
            {usedUpstreams(detail).length > 0 && (
              <Section title="Uses upstreams">
                <Group gap={6}>
                  {usedUpstreams(detail).map((s) => (
                    <Badge key={s} variant="light" color="blue" size="sm">
                      {s}
                    </Badge>
                  ))}
                </Group>
                <Text fz="xs" c="dimmed" mt={4}>
                  Agents are warned when they can't reach one of these.
                </Text>
              </Section>
            )}
            <Section title="Identity">
              <Stack gap="xs">
                {detail.metadataLocked && (
                  <Text fz="xs" c="dimmed">
                    Title, description and trigger hints are fixed while this skill is published or
                    in review. Ask an admin to change them, or unpublish it first.
                  </Text>
                )}
                <TextInput
                  label="Title"
                  value={draftTitle}
                  onChange={(e) => setDraftTitle(e.currentTarget.value)}
                  disabled={busy || metaReadOnly}
                />
                <Textarea
                  label="Description"
                  description="When should the agent invoke this skill?"
                  value={draftDesc}
                  onChange={(e) => setDraftDesc(e.currentTarget.value)}
                  minRows={2}
                  disabled={busy || metaReadOnly}
                />
                <Textarea
                  label="Trigger hints"
                  description="Optional extra 'when X' hints. Appended before the body."
                  value={draftTrigger}
                  onChange={(e) => setDraftTrigger(e.currentTarget.value)}
                  minRows={2}
                  disabled={busy || metaReadOnly}
                />
                <KV k="Slug" v={<code style={{ fontSize: 11 }}>{detail.slug}</code>} />
                {!metaReadOnly && (
                  <SaveBar
                    dirty={dirty}
                    busy={busy}
                    disabled={!draftTitle.trim() || !draftDesc.trim()}
                    onSave={saveMetadata}
                    onReset={() => {
                      setDraftTitle(detail.title)
                      setDraftDesc(detail.description)
                      setDraftTrigger(detail.triggerText)
                    }}
                  />
                )}
              </Stack>
            </Section>


              {detail.canWrite && (
                <Section title="Delete">
                  <Stack gap="xs">
                    <Text fz="sm">
                      Agents stop seeing the skill. Its body and revisions stay in storage.
                    </Text>
                    <Group>
                      <Button variant="default" color="red" onClick={remove} disabled={busy}>
                        Delete this skill…
                      </Button>
                    </Group>
                  </Stack>
                </Section>
              )}
            </>
          )
        },
        {
          value: 'publishing',
          label: 'Publishing',
          content: (
            <PublishingSection
              detail={detail}
              isAdmin={isAdmin}
              confirm={confirm}
              onChanged={reloadDetail}
            />
          )
        },
        ...(isAdmin
          ? [
              {
                value: 'attachments',
                label: `Attachments (${detail.attachments.length})`,
                content: (
                  <>
                    <Text fz="sm" c="dimmed">
                      An attached skill is offered to agents together with that upstream or tool.
                    </Text>
                    <AttachManager
                      skillId={skillId}
                      attachments={detail.attachments}
                      declaredUpstreams={usedUpstreams(detail)}
                      confirm={confirm}
                      onChanged={reloadDetail}
                    />
                  </>
                )
              }
            ]
          : [])
      ]}
    />
  )
}

/** Upstreams a skill declares it uses: its attachments plus the upstreams it
 *  was AI-drafted against (from the opaque drafterMeta). */
function usedUpstreams(d: SkillDetail): string[] {
  const fromAttach = d.attachments.map((a) => a.upstreamSlug)
  const meta = d.drafterMeta as { upstreams?: unknown } | null | undefined
  const fromDraft =
    meta && Array.isArray(meta.upstreams)
      ? (meta.upstreams as unknown[]).filter((s): s is string => typeof s === 'string')
      : []
  return [...new Set([...fromAttach, ...fromDraft])]
}

/**
 * The page's one lifecycle control: where the skill stands, and the
 * actions that apply. Its own component so the hook only runs once the
 * detail has loaded.
 */
function PublishingSection({
  detail,
  isAdmin,
  confirm,
  onChanged
}: {
  detail: SkillDetail
  isAdmin: boolean
  confirm: (opts: ConfirmOpts) => Promise<boolean>
  onChanged: () => Promise<void>
}) {
  const { buttons, notices } = useLifecycleControl({
    detail,
    isAdmin,
    confirm,
    onChanged,
    showArchive: true
  })
  return (
    <Stack gap="xs">
      <LifecycleBadge skill={detail} />
      <Text fz="xs" c="dimmed">
        {lifecycleHint(detail)}
      </Text>
      {notices}
      {buttons && <Group gap="xs">{buttons}</Group>}
    </Stack>
  )
}
