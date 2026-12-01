import { useCallback, useEffect, useState } from 'react'
import { Alert, Badge, Button, Drawer, Group, Stack, Text, TextInput, Textarea } from '@mantine/core'
import type { SkillDetail } from '@ctxlayer/shared'
import { KV, Section } from '../../components/admin-bits'
import { deleteSkill, fetchSkill, patchSkill, skillExportUrl } from '../../lib/api'
import { LifecycleBadge } from './badges'
import { lifecycleHint, useLifecycleControl } from './LifecycleControl'
import { useBusyAction } from '../../lib/use-busy'
import { useDialogs, useDrawerConfirm, type ConfirmOpts } from '../../lib/dialogs'
import { explain } from './helpers'
import { AttachManager } from './AttachManager'
import { DrafterMetaCard } from './DrafterMetaCard'

export function SkillDrawer({
  skillId,
  isAdmin,
  onClose,
  onChanged,
  onOpenEditor
}: {
  skillId: string
  // Attaching a skill to an upstream is admin-only — the Attachments
  // section renders only for admins.
  isAdmin: boolean
  onClose: () => void
  onChanged: () => void
  onOpenEditor: (id: string) => void
}) {
  const { alert } = useDialogs()
  const { hidden, confirm, reveal } = useDrawerConfirm()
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
    load(ctrl.signal)
    return () => ctrl.abort()
  }, [load])

  const { busy, run: withBusy } = useBusyAction({
    explain,
    setError,
    onStart: () => setInfo(null)
  })

  const saveMetadata = () =>
    withBusy(async () => {
      const patch: Record<string, string> = {}
      if (draftTitle.trim() && draftTitle !== detail?.title) patch.title = draftTitle.trim()
      if (draftDesc.trim() && draftDesc !== detail?.description)
        patch.description = draftDesc.trim()
      if (draftTrigger !== detail?.triggerText) patch.triggerText = draftTrigger
      if (Object.keys(patch).length === 0) {
        setInfo('No changes to save.')
        return
      }
      await patchSkill(skillId, patch)
      setInfo('Saved.')
      await load()
      onChanged()
    }, 'Save metadata')

  const remove = async () => {
    // The confirm slides this drawer out of the way and back on cancel
    // (useDrawerConfirm); keepHiddenOnConfirm holds it hidden through the
    // delete so it doesn't flash back before unmounting.
    const ok = await confirm(
      {
        title: 'Delete skill?',
        message:
          'Soft-deletes the skill. Body + revisions remain in storage; admins can no longer find it via the SPA.',
        confirmLabel: 'Delete',
        danger: true
      },
      { keepHiddenOnConfirm: true }
    )
    if (!ok) return
    try {
      await deleteSkill(skillId)
      onChanged()
      onClose()
    } catch (err) {
      reveal() // delete failed — bring the drawer back so the error is visible
      await alert({ title: 'Delete failed', message: explain(err) })
    }
  }

  // A reader (not the owner, not an admin) gets a read-only view; so does
  // an author whose metadata is frozen by the review policy.
  const metaReadOnly = !detail?.canWrite || !!detail?.metadataLocked

  if (!detail && !error) {
    return (
      <Drawer
        opened={!hidden}
        onClose={onClose}
        title="Skill · loading…"
        position="right"
        size="md"
        padding="md"
      >
        <Text c="dimmed">Loading…</Text>
      </Drawer>
    )
  }

  return (
    <Drawer
      opened={!hidden}
      onClose={onClose}
      title={detail ? `Skill · ${detail.title}` : 'Skill'}
      position="right"
      size="md"
      padding="md"
    >
      <Stack gap="md">
        {error && (
          <Alert color="red" variant="light" radius="sm">
            {error}
          </Alert>
        )}
        {info && (
          <Alert
            color="green"
            variant="light"
            radius="sm"
            withCloseButton
            onClose={() => setInfo(null)}
          >
            {info}
          </Alert>
        )}

        {detail && (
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
                  <Group justify="flex-end">
                    <Button size="xs" onClick={saveMetadata} loading={busy}>
                      Save metadata
                    </Button>
                  </Group>
                )}
              </Stack>
            </Section>

            <Section title="Publishing">
              <PublishingSection
                detail={detail}
                isAdmin={isAdmin}
                confirm={confirm}
                onChanged={async () => {
                  await load()
                  onChanged()
                }}
              />
            </Section>

            {isAdmin && (
              <Section title="Attachments">
                <AttachManager
                  skillId={skillId}
                  attachments={detail.attachments}
                  declaredUpstreams={usedUpstreams(detail)}
                  confirm={confirm}
                  onChanged={async () => {
                    await load()
                    onChanged()
                  }}
                />
              </Section>
            )}

            <Section title="Body">
              <Stack gap="xs">
                <Text fz="xs" c="dimmed">
                  {detail.canWrite
                    ? 'Edit the skill body in the full-page editor, or download it as a'
                    : 'Read the skill, or download it as a'}
                  <code style={{ fontSize: 11 }}> SKILL.md</code> for Claude Code.
                </Text>
                <Group justify="flex-end">
                  <Button
                    size="xs"
                    variant="default"
                    component="a"
                    href={skillExportUrl(skillId)}
                    download={`${detail.slug}.SKILL.md`}
                  >
                    Download SKILL.md
                  </Button>
                  <Button size="xs" onClick={() => onOpenEditor(skillId)}>
                    {detail.canWrite ? 'Open editor' : 'Open'}
                  </Button>
                </Group>
              </Stack>
            </Section>

            {detail.canWrite && (
              <Section title="Danger zone">
                <Group justify="flex-end">
                  <Button size="xs" variant="default" color="red" onClick={remove} disabled={busy}>
                    Delete skill
                  </Button>
                </Group>
              </Section>
            )}
          </>
        )}
      </Stack>
    </Drawer>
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
 * The drawer's one lifecycle control: where the skill stands, and the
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
