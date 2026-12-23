import { useEffect, useRef, useState } from 'react'
import { Alert, Button, Group, Text, UnstyledButton } from '@mantine/core'
import type {
  ArtifactComment,
  ArtifactComments,
  ArtifactQuote,
  SavedArtifactComment,
  UserSummary
} from '@ctxlayer/shared'
import {
  deleteArtifactComment,
  editArtifactComment,
  markArtifactCommentsRead,
  postArtifactComment,
  resolveArtifactThread
} from '../../lib/api'
import { useDialogs } from '../../lib/dialogs'
import { personLabel } from '../../lib/person'
import { useBusyAction } from '../../lib/use-busy'
import { CommentEditor } from './CommentEditor'
import { CommentThread } from './CommentThread'
import { explain } from './helpers'
import { CloseIcon } from './icons'

/**
 * The comments on an artifact, in a card over the page. It is outside the page's
 * frame, so the page can neither read them nor draw over them. Opening it marks
 * them as seen; `onSeen` lets the bar's count follow. While closed it stays in the
 * page, hidden, so that text that was not sent is still there.
 */
export function CommentsPanel({
  artifactId,
  open,
  data,
  reload,
  quote,
  onQuote,
  onDraft,
  active,
  found,
  onShow,
  onSeen,
  onGiveAccess,
  onClose
}: {
  artifactId: string
  open: boolean
  data: ArtifactComments | null
  reload: () => Promise<void>
  /** Selected on the page: what the new comment is about. */
  quote: ArtifactQuote | null
  onQuote: (quote: ArtifactQuote | null) => void
  /** Whether there is text in the box for a new comment. */
  onDraft: (writing: boolean) => void
  /** The thread to bring into view. */
  active: { id: string } | null
  /** Threads whose text is on the page now. Null when that is not known. */
  found: string[] | null
  /** Show the text of a thread on the page. */
  onShow: (threadId: string) => void
  onSeen: () => Promise<unknown>
  /** Let someone read and write comments. Null when the reader may not decide that. */
  onGiveAccess: ((userId: string) => Promise<void>) | null
  onClose: () => void
}) {
  const dialogs = useDialogs()
  const [error, setError] = useState<string | null>(null)
  const [showResolved, setShowResolved] = useState(false)
  // Mentioned in what was posted last, but without access to it.
  const [cannotRead, setCannotRead] = useState<UserSummary[]>([])
  // How many replies and edits are being written, by thread.
  const [drafts, setDrafts] = useState<Record<string, number>>({})
  const { busy, run } = useBusyAction({ explain, setError })
  // What had been seen when the panel opened: "New" stays put while it is open.
  const seenBefore = useRef<number | null>(null)
  if (!open) seenBefore.current = null
  else if (data) seenBefore.current ??= data.lastReadSeq
  const unseen =
    open && data && (data.lastSeq > data.lastReadSeq || data.newMentions > 0) ? data.lastSeq : 0
  useEffect(() => {
    if (!unseen) return
    // Best effort: at worst they still count as new.
    void markArtifactCommentsRead(artifactId, unseen)
      .then(() => Promise.all([onSeen(), reload()]))
      .catch(() => {})
  }, [artifactId, unseen])

  // Also when returning from the page itself, which has the focus while in use.
  useEffect(() => {
    if (!open) return
    const refresh = () => void reload()
    refresh()
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  }, [open, reload])

  /** Resolves to whether it worked, so that an editor keeps text that was not saved. */
  async function change(label: string, action: () => Promise<void>): Promise<boolean> {
    let done = false
    await run(async () => {
      await action()
      done = true
      await reload()
    }, label)
    return done
  }

  const save = (label: string, action: () => Promise<SavedArtifactComment>) =>
    change(label, async () => setCannotRead((await action()).cannotRead))

  async function remove(commentId: string) {
    const ok = await dialogs.confirm({
      title: 'Delete this comment?',
      message: 'Its text is removed for everyone. This cannot be undone.',
      confirmLabel: 'Delete',
      danger: true
    })
    if (ok) await change('Delete', () => deleteArtifactComment(artifactId, commentId))
  }

  const threads = data?.threads ?? []
  const resolvedCount = threads.filter((t) => t.resolvedAt).length
  // One that is resolved meanwhile stays while something is being written in it.
  const shown = threads.filter(
    (t) => showResolved || !t.resolvedAt || t.id === active?.id || drafts[t.id]
  )

  const isNew = (c: ArtifactComment) => !c.mine && !c.deleted && c.seq > (seenBefore.current ?? 0)

  return (
    <aside className="artifact-comments" aria-label="Comments" hidden={!open}>
      <div className="artifact-comments-head">
        <h2>Comments</h2>
        {resolvedCount > 0 && (
          <UnstyledButton
            className="artifact-button"
            aria-pressed={showResolved}
            onClick={() => setShowResolved(!showResolved)}
          >
            {showResolved ? 'Hide' : 'Show'} resolved ({resolvedCount})
          </UnstyledButton>
        )}
        <UnstyledButton className="artifact-button" aria-label="Close comments" onClick={onClose}>
          <CloseIcon />
        </UnstyledButton>
      </div>
      <div className="artifact-comments-body">
        {error && (
          <Alert color="red" variant="light" radius="md" mb="sm">
            {error}
          </Alert>
        )}
        {cannotRead.map((person) => (
          <Alert
            key={person.id}
            color="yellow"
            variant="light"
            radius="md"
            mb="sm"
            withCloseButton
            closeButtonLabel="Dismiss"
            onClose={() => setCannotRead(cannotRead.filter((p) => p !== person))}
          >
            <Text fz="sm">
              {personLabel(person)} cannot read the comments on this page, and is not told about
              this one.
              {!onGiveAccess && ' The owner of the page can give access.'}
            </Text>
            {onGiveAccess && (
              <Button
                size="compact-sm"
                radius="md"
                variant="default"
                mt={6}
                disabled={busy}
                onClick={() =>
                  void change('Give access', async () => {
                    await onGiveAccess(person.id)
                    setCannotRead(cannotRead.filter((p) => p !== person))
                  })
                }
              >
                Give comment access
              </Button>
            )}
          </Alert>
        ))}
        {data && (
          <>
            {quote && (
              <Group gap={4} mb={6} wrap="nowrap" align="flex-start">
                <blockquote className="artifact-quote is-whole">{quote.text}</blockquote>
                <UnstyledButton
                  className="artifact-button"
                  aria-label="Comment on the whole page instead"
                  title="Comment on the whole page instead"
                  onClick={() => onQuote(null)}
                >
                  <CloseIcon />
                </UnstyledButton>
              </Group>
            )}
            <CommentEditor
              label="New comment"
              placeholder={
                quote ? 'Comment on this text…' : 'Add a comment. Type @ to mention someone…'
              }
              submitLabel="Comment"
              busy={busy}
              showFor={quote}
              onDraft={onDraft}
              onSubmit={async (text, mentions) => {
                const saved = await save('Comment', () =>
                  postArtifactComment(artifactId, text, { mentions, ...(quote ? { quote } : {}) })
                )
                if (saved) onQuote(null)
                return saved
              }}
            />
            {shown.length === 0 && (
              <Text fz="sm" c="dimmed" mt="sm">
                {threads.length === 0 ? 'No comments yet.' : 'No open comments.'} Select text on the
                page to comment on it.
              </Text>
            )}
            <ul className="artifact-threads">
              {shown.map((thread) => (
                <CommentThread
                  key={thread.id}
                  thread={thread}
                  isNew={isNew}
                  active={active?.id === thread.id ? active : null}
                  onPage={found && found.includes(thread.id)}
                  onShow={() => onShow(thread.id)}
                  busy={busy}
                  onReply={(text, mentions) =>
                    save('Reply', () =>
                      postArtifactComment(artifactId, text, { threadId: thread.id, mentions })
                    )
                  }
                  onEdit={(commentId, text, mentions) =>
                    save('Save', () => editArtifactComment(artifactId, commentId, text, mentions))
                  }
                  onDraft={(writing) =>
                    setDrafts((now) => ({
                      ...now,
                      [thread.id]: (now[thread.id] ?? 0) + (writing ? 1 : -1)
                    }))
                  }
                  onDelete={(commentId) => void remove(commentId)}
                  onResolve={(resolved) =>
                    void change(resolved ? 'Resolve' : 'Reopen', () =>
                      resolveArtifactThread(artifactId, thread.id, resolved)
                    )
                  }
                />
              ))}
            </ul>
          </>
        )}
      </div>
    </aside>
  )
}
