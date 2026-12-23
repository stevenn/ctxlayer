import { useEffect, useRef, useState } from 'react'
import { Button, Combobox, Group, Stack, Textarea, useCombobox } from '@mantine/core'
import { ARTIFACT_COMMENT_MAX_CHARS, ARTIFACT_MENTIONS_MAX, mentionLabel } from '@ctxlayer/shared'
import { accountIdOf } from '../../lib/api'
import { usePeopleSearch, type FoundPerson } from '../../lib/use-people-search'
import { mentionBeing } from './mention-text'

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
  onDraft?: (writing: boolean) => void
}) {
  const [text, setText] = useState(initial)
  const trimmed = text.trim()
  const box = useRef<HTMLTextAreaElement>(null)
  // Who was picked, by id, with the name that is in the text.
  const [picked, setPicked] = useState<Record<string, string>>({})
  const [typing, setTyping] = useState<{ at: number; query: string } | null>(null)
  const [failed, setFailed] = useState<string | null>(null)
  const { people, labelOf } = usePeopleSearch(typing?.query ?? '')
  const offering = typing !== null && people.length > 0
  const combobox = useCombobox({ opened: offering, onDropdownClose: () => setTyping(null) })
  useEffect(() => {
    if (offering) combobox.selectFirstOption()
  }, [people, offering])

  function follow(value: string, caret: number) {
    // Whoever is no longer in the text can be picked again, or someone of the same name.
    const kept = Object.entries(picked).filter(([, label]) => value.includes(`@${label}`))
    if (kept.length < Object.keys(picked).length) setPicked(Object.fromEntries(kept))
    const done = mentioned.filter((label) => initial.includes(`@${label}`))
    setTyping(mentionBeing(value, caret, [...done, ...kept.map(([, label]) => label)]))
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
    setPicked((now) => ({ ...now, [id]: label }))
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
  useEffect(() => onDraft?.(trimmed !== ''), [trimmed])

  async function submit() {
    if (!trimmed || busy) return
    const mentions = Object.keys(picked).filter((id) => trimmed.includes(`@${picked[id]}`))
    if (mentions.length > ARTIFACT_MENTIONS_MAX) {
      setFailed(`Mention at most ${ARTIFACT_MENTIONS_MAX} people in one comment.`)
      return
    }
    if (!(await onSubmit(trimmed, mentions))) return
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
            error={failed}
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
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                e.preventDefault()
                void submit()
              }
            }}
          />
        </Combobox.Target>
        <Combobox.Dropdown>
          <Combobox.Options aria-label="Colleagues to mention">
            {people.map((p) => (
              <Combobox.Option key={p.email} value={p.email} title={p.email}>
                {labelOf(p)}
              </Combobox.Option>
            ))}
          </Combobox.Options>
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
