import { useEffect, useRef, useState } from 'react'
import { Alert, Text, UnstyledButton } from '@mantine/core'
import type { ArtifactComment } from '@ctxlayer/shared'
import {
  deleteArtifactComment,
  editArtifactComment,
  fetchArtifactComments,
  markArtifactCommentsRead,
  postArtifactComment,
  resolveArtifactThread
} from '../../lib/api'
import { useDialogs } from '../../lib/dialogs'
import { useBusyAction } from '../../lib/use-busy'
import { useLoad } from '../../lib/use-load'
import { CommentEditor } from './CommentEditor'
import { CommentThread } from './CommentThread'
import { explain } from './helpers'
import { CloseIcon } from './icons'

/**
 * The comments on an artifact, in a card over the page. It is outside the page's
 * frame, so the page can neither read them nor draw over them. Opening it marks them as seen;
 * `onSeen` lets the bar's count follow.
 */
export function CommentsPanel({
  artifactId,
  onSeen,
  onClose
}: {
  artifactId: string
  onSeen: () => Promise<unknown>
  onClose: () => void
}) {
  const dialogs = useDialogs()
  const [error, setError] = useState<string | null>(null)
  const [showResolved, setShowResolved] = useState(false)
  const { busy, run } = useBusyAction({ explain, setError })
  // What had been seen when the panel opened: "New" stays put while it is open.
  const seenBefore = useRef<number | null>(null)
  const { data, reload } = useLoad(
    async (signal) => {
      const comments = await fetchArtifactComments(artifactId, signal)
      seenBefore.current ??= comments.lastReadSeq
      if (comments.lastSeq > comments.lastReadSeq) {
        // Best effort: at worst they still count as new.
        void markArtifactCommentsRead(artifactId, comments.lastSeq)
          .then(onSeen)
          .catch(() => {})
      }
      return comments
    },
    [artifactId],
    { explain, onError: setError }
  )

  // Also when returning from the page itself, which has the focus while in use.
  useEffect(() => {
    const refresh = () => void reload()
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  }, [reload])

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
  const shown = threads.filter((t) => showResolved || !t.resolvedAt)

  const isNew = (c: ArtifactComment) => !c.mine && !c.deleted && c.seq > (seenBefore.current ?? 0)

  return (
    <aside className="artifact-comments" aria-label="Comments">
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
        {data && (
          <>
            <CommentEditor
              label="New comment"
              placeholder="Add a comment…"
              submitLabel="Comment"
              busy={busy}
              onSubmit={(text) => change('Comment', () => postArtifactComment(artifactId, text))}
            />
            {shown.length === 0 && (
              <Text fz="sm" c="dimmed" mt="sm">
                {threads.length === 0 ? 'No comments yet.' : 'No open comments.'}
              </Text>
            )}
            <ul className="artifact-threads">
              {shown.map((thread) => (
                <CommentThread
                  key={thread.id}
                  thread={thread}
                  isNew={isNew}
                  busy={busy}
                  onReply={(text) =>
                    change('Reply', () => postArtifactComment(artifactId, text, thread.id))
                  }
                  onEdit={(commentId, text) =>
                    change('Save', () => editArtifactComment(artifactId, commentId, text))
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
