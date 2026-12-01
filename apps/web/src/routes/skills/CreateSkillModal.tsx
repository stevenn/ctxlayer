import { useState } from 'react'
import { Button, FileButton, Group, Text, TextInput, Textarea } from '@mantine/core'
import {
  parseSkillMd,
  SKILL_IMPORT_MAX_CHARS,
  SkillSlug,
  SLUG_PREFIX,
  type CreateSkillRequest
} from '@ctxlayer/shared'
import { FormModalShell } from '../../components/form-modal-shell'
import { createSkill } from '../../lib/api'
import { useBusyAction } from '../../lib/use-busy'
import { useSlugSuggest } from '../../lib/use-slug-suggest'
import { explain } from './helpers'

/**
 * New skill — blank, or started from an existing SKILL.md (pick a file, or
 * paste one into the body field). Importing fills the title, description and
 * slug from the file's frontmatter where they are still empty and puts the
 * rest in the body. Either way the result is a private draft.
 */
export function CreateSkillModal({
  onClose,
  onCreated
}: {
  onClose: () => void
  onCreated: (id: string) => void
}) {
  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [bodyMd, setBodyMd] = useState('')
  // One error state shared by the pre-submit validation and the create call.
  const [error, setError] = useState<string | null>(null)
  const { busy, run: withBusy } = useBusyAction({ explain, setError })
  const slugField = useSlugSuggest('skill', title)

  function applySkillMd(text: string) {
    if (text.length > SKILL_IMPORT_MAX_CHARS) {
      setError('That file is too large to import as a skill.')
      return
    }
    setError(null)
    const parsed = parseSkillMd(text)
    setBodyMd(parsed.body)
    if (!title.trim()) setTitle(parsed.heading ?? titleFromName(parsed.name) ?? '')
    if (!description.trim() && parsed.description) setDescription(parsed.description.slice(0, 500))
    // Keep the file's own name as the slug when it already follows the
    // `sk-` convention, so a re-imported export lands on the same name.
    if (
      !slugField.touched &&
      parsed.name?.startsWith(`${SLUG_PREFIX.skill}-`) &&
      SkillSlug.safeParse(parsed.name).success
    ) {
      slugField.setSlug(parsed.name)
    }
  }

  async function importFile(file: File | null) {
    if (!file) return
    try {
      applySkillMd(await file.text())
    } catch {
      setError('Could not read that file.')
    }
  }

  async function submit() {
    if (!title.trim() || !description.trim()) {
      setError('Title and description are required.')
      return
    }
    await withBusy(async () => {
      const input: CreateSkillRequest = {
        title: title.trim(),
        description: description.trim(),
        slug: slugField.slug.trim() || undefined,
        bodyMd: bodyMd.trim() ? bodyMd : undefined
      }
      const { id } = await createSkill(input)
      onCreated(id)
    }, 'Create draft')
  }

  return (
    <FormModalShell
      title="New skill"
      size="md"
      centered={false}
      error={error}
      errorFirst
      busy={busy}
      submitLabel="Create draft"
      onSubmit={submit}
      onClose={onClose}
    >
      <Group justify="space-between" align="center">
        <Text fz="xs" c="dimmed">
          Start blank, or from a SKILL.md you already have.
        </Text>
        <FileButton onChange={importFile} accept=".md,text/markdown,text/plain">
          {(props) => (
            <Button {...props} size="xs" variant="default" disabled={busy}>
              Import SKILL.md…
            </Button>
          )}
        </FileButton>
      </Group>
      <TextInput
        label="Title"
        placeholder="e.g. Linear customer-bug triage"
        value={title}
        onChange={(e) => setTitle(e.currentTarget.value)}
        required
        autoFocus
      />
      <TextInput
        label="Slug"
        description="Auto-filled from the title; edit to customise. Must start with sk-. Immutable after creation."
        value={slugField.slug}
        onChange={(e) => slugField.setSlug(e.currentTarget.value)}
      />
      <Textarea
        label="Description"
        description="One-line trigger: when should the agent use this skill?"
        placeholder="When a customer reports a bug, file it in Linear ENG with the triage label."
        value={description}
        onChange={(e) => setDescription(e.currentTarget.value)}
        minRows={2}
        maxLength={500}
        required
      />
      <Textarea
        label="Body (optional)"
        description="Markdown. Paste a whole SKILL.md here and its frontmatter fills the fields above. You can also write the body in the editor after creating."
        value={bodyMd}
        onChange={(e) => setBodyMd(e.currentTarget.value)}
        onPaste={(e) => {
          // A pasted file with frontmatter is an import, not body text.
          const text = e.clipboardData.getData('text')
          if (!bodyMd.trim() && /^﻿?---[ \t]*\r?\n/.test(text)) {
            e.preventDefault()
            applySkillMd(text)
          }
        }}
        minRows={4}
        maxRows={12}
        autosize
        styles={{ input: { fontFamily: 'var(--mantine-font-family-monospace)', fontSize: 12 } }}
      />
    </FormModalShell>
  )
}

/** `sk-linear-bug-triage` → `Linear bug triage`. */
function titleFromName(name: string | null): string | null {
  if (!name) return null
  const words = name.replace(new RegExp(`^${SLUG_PREFIX.skill}-`), '').replace(/[-_]+/g, ' ').trim()
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : null
}
