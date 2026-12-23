import { useState, type ReactNode } from 'react'
import { Button, Group, Stack, Textarea } from '@mantine/core'
import { ARTIFACT_COMMENT_MAX_CHARS } from '@ctxlayer/shared'

/** A text box for a comment. It empties only once `onSubmit` says it was saved. */
export function CommentEditor({
  label,
  placeholder,
  submitLabel,
  initial = '',
  busy,
  onSubmit,
  onCancel,
  extra
}: {
  label: string
  placeholder?: string
  submitLabel: string
  initial?: string
  busy: boolean
  onSubmit: (text: string) => Promise<boolean>
  onCancel?: () => void
  extra?: ReactNode
}) {
  const [text, setText] = useState(initial)
  const trimmed = text.trim()

  async function submit() {
    if (!trimmed || busy) return
    if (await onSubmit(trimmed)) setText('')
  }

  return (
    <Stack gap={6}>
      <Textarea
        size="sm"
        autosize
        minRows={1}
        maxRows={10}
        aria-label={label}
        placeholder={placeholder}
        maxLength={ARTIFACT_COMMENT_MAX_CHARS}
        value={text}
        onChange={(e) => setText(e.currentTarget.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
            e.preventDefault()
            void submit()
          }
        }}
      />
      {(trimmed || onCancel || extra) && (
        <Group gap="xs" justify="flex-end">
          {extra}
          {onCancel && (
            <Button size="compact-xs" variant="default" onClick={onCancel}>
              Cancel
            </Button>
          )}
          {(trimmed || onCancel) && (
            <Button size="compact-xs" disabled={busy || !trimmed} onClick={() => void submit()}>
              {submitLabel}
            </Button>
          )}
        </Group>
      )}
    </Stack>
  )
}
