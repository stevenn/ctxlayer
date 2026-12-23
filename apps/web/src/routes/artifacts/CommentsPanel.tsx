import { useEffect, useRef, useState } from 'react'
import { ActionIcon, Alert, Badge, Button, Checkbox, Group, Stack, Text } from '@mantine/core'
import type { ArtifactCommentThread } from '@ctxlayer/shared'
import {
  deleteArtifactComment,
  editArtifactComment,
  fetchArtifactComments,
  markArtifactCommentsRead,
  postArtifactComment,
  resolveArtifactThread
} from '../../lib/api'
import { useDialogs } from '../../lib/dialogs'
import { personLabel } from '../../lib/person'
import { relativeTime } from '../../lib/time'
import { useBusyAction } from '../../lib/use-busy'
import { useLoad } from '../../lib/use-load'
import { CommentEditor } from './CommentEditor'
import { CommentItem } from './CommentItem'
import { explain } from './helpers'

/**
 * The comments on an artifact, beside the page and outside its frame, so the page
 * can neither read them nor draw over them. Opening it marks them as seen;
 * `onSeen` lets the pill's count follow.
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

  const renderThread = (thread: ArtifactCommentThread) => (
    <Stack key={thread.id} component="li" gap="sm" className="artifact-thread">
      {[thread, ...thread.replies].map((comment) => (
        <CommentItem
          key={comment.id}
          comment={comment}
          isNew={!comment.mine && !comment.deleted && comment.seq > (seenBefore.current ?? 0)}
          isReply={comment !== thread}
          busy={busy}
          onEdit={(text) => change('Save', () => editArtifactComment(artifactId, comment.id, text))}
          onDelete={() => void remove(comment.id)}
        />
      ))}
      {thread.resolvedAt && (
        <Text fz="xs" c="dimmed">
          Resolved{thread.resolvedBy ? ` by ${personLabel(thread.resolvedBy)}` : ''}{' '}
          {relativeTime(thread.resolvedAt)}
        </Text>
      )}
      <CommentEditor
        label="Reply"
        placeholder={thread.resolvedAt ? 'Reply and reopen…' : 'Reply…'}
        submitLabel="Reply"
        busy={busy}
        onSubmit={(text) => change('Reply', () => postArtifactComment(artifactId, text, thread.id))}
        extra={
          thread.canResolve && (
            <Button
              size="compact-xs"
              variant="subtle"
              disabled={busy}
              onClick={() =>
                void change(thread.resolvedAt ? 'Reopen' : 'Resolve', () =>
                  resolveArtifactThread(artifactId, thread.id, !thread.resolvedAt)
                )
              }
            >
              {thread.resolvedAt ? 'Reopen' : 'Resolve'}
            </Button>
          )
        }
      />
    </Stack>
  )

  return (
    <aside className="artifact-comments" aria-label="Comments">
      <Group justify="space-between" wrap="nowrap" p="sm" className="artifact-comments-head">
        <Group gap="xs">
          <Text fw={600}>Comments</Text>
          {data && (
            <Badge size="sm" variant="light" color="gray">
              {threads.length - resolvedCount} open
            </Badge>
          )}
        </Group>
        <ActionIcon variant="subtle" color="gray" aria-label="Close comments" onClick={onClose}>
          ×
        </ActionIcon>
      </Group>
      <Stack gap="md" p="sm" className="artifact-comments-body">
        {error && (
          <Alert color="red" variant="light" radius="sm">
            {error}
          </Alert>
        )}
        {data && (
          <>
            <CommentEditor
              label="New comment"
              placeholder="Write a comment…"
              submitLabel="Comment"
              busy={busy}
              onSubmit={(text) => change('Comment', () => postArtifactComment(artifactId, text))}
            />
            {resolvedCount > 0 && (
              <Checkbox
                size="xs"
                label={`Show resolved (${resolvedCount})`}
                checked={showResolved}
                onChange={(e) => setShowResolved(e.currentTarget.checked)}
              />
            )}
            {shown.length === 0 ? (
              <Text fz="sm" c="dimmed">
                {threads.length === 0 ? 'No comments yet.' : 'No open comments.'}
              </Text>
            ) : (
              <ul className="artifact-threads">{shown.map(renderThread)}</ul>
            )}
          </>
        )}
      </Stack>
    </aside>
  )
}
