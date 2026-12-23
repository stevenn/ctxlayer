import { useEffect, useRef, useState } from 'react'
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
  autoFocus,
  showFor,
  onDraft
}: {
  label: string
  placeholder?: string
  submitLabel: string
  initial?: string
  busy: boolean
  onSubmit: (text: string) => Promise<boolean>
  onCancel?: () => void
  autoFocus?: boolean
  /**
   * Scroll here whenever this becomes something else than null. It does not take the
   * focus: the page asks for this, and would then have the person's next keys typed,
   * and posted, here.
   */
  showFor?: object | null
  onDraft?: (writing: boolean) => void
}) {
  const [text, setText] = useState(initial)
  const trimmed = text.trim()
  const box = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    if (showFor) box.current?.scrollIntoView({ block: 'nearest' })
  }, [showFor])
  useEffect(() => onDraft?.(trimmed !== ''), [trimmed])

  async function submit() {
    if (!trimmed || busy) return
    if (await onSubmit(trimmed)) setText('')
  }

  return (
    <Stack gap={6}>
      <Textarea
        ref={box}
        size="sm"
        autosize
        radius="md"
        minRows={1}
        maxRows={10}
        aria-label={label}
        autoFocus={autoFocus}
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
      {(trimmed || onCancel) && (
        <Group gap="xs" justify="flex-end">
          {onCancel && (
            <Button size="compact-sm" radius="md" variant="default" onClick={onCancel}>
              Cancel
            </Button>
          )}
          <Button
            size="compact-sm"
            radius="md"
            disabled={busy || !trimmed}
            onClick={() => void submit()}
          >
            {submitLabel}
          </Button>
        </Group>
      )}
    </Stack>
  )
}
