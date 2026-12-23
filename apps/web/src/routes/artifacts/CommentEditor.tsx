import { useEffect, useRef, useState } from 'react'
import { Button, Combobox, Group, Stack, Text, Textarea, useCombobox } from '@mantine/core'
import { ARTIFACT_COMMENT_MAX_CHARS, ARTIFACT_MENTIONS_MAX, mentionLabel } from '@ctxlayer/shared'
import { accountIdOf } from '../../lib/api'
import { searchNote, usePeopleSearch, type FoundPerson } from '../../lib/use-people-search'
import { mentionBeing, mentionEndingAt } from './mention-text'
import { MentionPills } from './MentionPills'

/**
 * A text box for a comment. It empties only once `onSubmit` says it was saved.
 * Typing `@` and a name offers colleagues to mention.
 */
export function CommentEditor({
  label,
  placeholder,
  submitLabel,
  initial = '',
  mentioned = [],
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
  /** Names that `initial` mentions already. */
  mentioned?: string[]
  busy: boolean
  /** `mentions` are the ids of the people that were picked and are still in the text. */
  onSubmit: (text: string, mentions: string[]) => Promise<boolean>
  onCancel?: () => void
  autoFocus?: boolean
  /**
   * Scroll here whenever this becomes something else than null. It does not take the
   * focus: the page asks for this, and would then have the person's next keys typed,
   * and posted, here.
   */
  showFor?: object | null
  /** True once there is text, false when that is gone or this closes. */
  onDraft?: (writing: boolean) => void
}) {
  const [text, setText] = useState(initial)
  const trimmed = text.trim()
  const box = useRef<HTMLTextAreaElement>(null)
  // Who was picked, by id, with the name that is in the text.
  const [picked, setPicked] = useState<Record<string, string>>({})
  const [typing, setTyping] = useState<{ at: number; query: string } | null>(null)
  const [failed, setFailed] = useState<string | null>(null)
  const labels = [...mentioned, ...Object.values(picked)]
  const { people, labelOf, state } = usePeopleSearch(typing?.query ?? '')
  const note = typing && searchNote(state)
  const offering = typing !== null && people.length > 0
  const combobox = useCombobox({
    opened: offering || !!note,
    onDropdownClose: () => setTyping(null)
  })
  useEffect(() => {
    if (offering) combobox.selectFirstOption()
  }, [people, offering])

  function follow(value: string, caret: number) {
    const done = mentioned.filter((label) => initial.includes(`@${label}`))
    setTyping(mentionBeing(value, caret, [...done, ...Object.values(picked)]))
  }

  async function mention(person: FoundPerson) {
    if (!typing) return
    const { at, query } = typing
    setTyping(null)
    setFailed(null)
    let id: string
    try {
      id = await accountIdOf(person)
    } catch {
      setFailed(`${person.name || person.email} could not be mentioned. Try again.`)
      return
    }
    const label = mentionLabel(person)
    const typed = `@${query}`
    // Someone picked before stays known, so that undo brings them back. Except when their
    // name is gone and now means someone else.
    setPicked((now) => {
      const others = Object.entries(now).filter(
        ([, known]) => known !== label || text.includes(`@${known}`)
      )
      return { ...Object.fromEntries(others), [id]: label }
    })
    // Unless it was changed while the account was being looked up.
    setText((now) =>
      now.startsWith(typed, at)
        ? `${now.slice(0, at)}@${label} ${now.slice(at + typed.length).replace(/^ /, '')}`
        : now
    )
    caretAfter.current = at + label.length + 2
  }
  // Put the caret behind the name once it is in the box.
  const caretAfter = useRef<number | null>(null)
  useEffect(() => {
    if (caretAfter.current === null) return
    box.current?.setSelectionRange(caretAfter.current, caretAfter.current)
    caretAfter.current = null
  }, [text])
  useEffect(() => {
    if (showFor) box.current?.scrollIntoView({ block: 'nearest' })
  }, [showFor])
  const writing = trimmed !== ''
  useEffect(() => {
    if (!writing) return
    onDraft?.(true)
    return () => onDraft?.(false)
  }, [writing])
  // What is typed while it is being saved would be lost.
  const [saving, setSaving] = useState(false)

  async function submit() {
    if (!trimmed || busy) return
    const mentions = Object.keys(picked).filter((id) => trimmed.includes(`@${picked[id]}`))
    if (mentions.length > ARTIFACT_MENTIONS_MAX) {
      setFailed(`Mention at most ${ARTIFACT_MENTIONS_MAX} people in one comment.`)
      return
    }
    setSaving(true)
    const saved = await onSubmit(trimmed, mentions)
    setSaving(false)
    if (!saved) return
    setText('')
    setPicked({})
    setTyping(null)
    setFailed(null)
  }

  return (
    <Stack gap={6}>
      <Combobox
        store={combobox}
        position="bottom-start"
        shadow="md"
        radius="md"
        onOptionSubmit={(email) => {
          const person = people.find((p) => p.email === email)
          if (person) void mention(person)
        }}
      >
        <Combobox.Target withKeyboardNavigation={offering}>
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
            readOnly={saving}
            error={failed}
            inputContainer={(input) => (
              <div style={{ position: 'relative' }}>
                {input}
                <MentionPills box={box} text={text} labels={labels} />
              </div>
            )}
            onChange={(e) => {
              setText(e.currentTarget.value)
              follow(e.currentTarget.value, e.currentTarget.selectionStart)
            }}
            onBlur={() => setTyping(null)}
            onKeyDown={(e) => {
              if (offering && e.key === 'Tab') {
                e.preventDefault()
                combobox.clickSelectedOption()
              }
              const { selectionStart: caret, selectionEnd } = e.currentTarget
              if (e.key === 'Backspace' && caret === selectionEnd) {
                // Selected first, so that the key removes the whole name, and undo restores it.
                const start = mentionEndingAt(text, caret, labels)
                if (start !== null) e.currentTarget.setSelectionRange(start, caret)
              }
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                e.preventDefault()
                void submit()
              }
            }}
          />
        </Combobox.Target>
        <Combobox.Dropdown>
          <Combobox.Options aria-label="Colleagues to mention">
            {note && <Combobox.Empty role="status">{note}</Combobox.Empty>}
            {people.map((p) => (
              <Combobox.Option key={p.email} value={p.email} title={p.email}>
                {labelOf(p)}
              </Combobox.Option>
            ))}
          </Combobox.Options>
          {offering && (
            <Combobox.Footer>
              <Text fz="xs" c="dimmed">
                Whoever you mention can open this page and comment on it.
              </Text>
            </Combobox.Footer>
          )}
        </Combobox.Dropdown>
      </Combobox>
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
