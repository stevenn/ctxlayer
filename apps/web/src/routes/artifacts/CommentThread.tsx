import { useState } from 'react'
import { Text, UnstyledButton } from '@mantine/core'
import type { ArtifactComment, ArtifactCommentThread } from '@ctxlayer/shared'
import { personLabel } from '../../lib/person'
import { relativeTime } from '../../lib/time'
import { CommentEditor } from './CommentEditor'
import { CommentItem } from './CommentItem'
import { CheckIcon, ReopenIcon } from './icons'

/** A comment with its replies. The reply box opens on request. */
export function CommentThread({
  thread,
  isNew,
  busy,
  onReply,
  onEdit,
  onDelete,
  onResolve
}: {
  thread: ArtifactCommentThread
  isNew: (comment: ArtifactComment) => boolean
  busy: boolean
  onReply: (text: string) => Promise<boolean>
  onEdit: (commentId: string, text: string) => Promise<boolean>
  onDelete: (commentId: string) => void
  onResolve: (resolved: boolean) => void
}) {
  const [replying, setReplying] = useState(false)
  const resolved = !!thread.resolvedAt
  const item = (comment: ArtifactComment, action?: React.ReactNode) => (
    <CommentItem
      key={comment.id}
      comment={comment}
      isNew={isNew(comment)}
      busy={busy}
      action={action}
      onEdit={(text) => onEdit(comment.id, text)}
      onDelete={() => onDelete(comment.id)}
    />
  )
  const resolveLabel = resolved ? 'Reopen' : 'Resolve'
  return (
    <li className="artifact-thread">
      {item(
        thread,
        thread.canResolve && (
          <UnstyledButton
            className="artifact-button"
            aria-label={resolveLabel}
            title={resolveLabel}
            disabled={busy}
            onClick={() => onResolve(!resolved)}
          >
            {resolved ? <ReopenIcon /> : <CheckIcon />}
          </UnstyledButton>
        )
      )}
      {thread.replies.length > 0 && (
        <div className="artifact-replies">{thread.replies.map((reply) => item(reply))}</div>
      )}
      {resolved && (
        <Text fz="xs" c="dimmed">
          Resolved{thread.resolvedBy ? ` by ${personLabel(thread.resolvedBy)}` : ''}{' '}
          {relativeTime(thread.resolvedAt)}
        </Text>
      )}
      {replying ? (
        <CommentEditor
          label="Your reply"
          placeholder={resolved ? 'Reply and reopen…' : 'Reply…'}
          submitLabel="Reply"
          busy={busy}
          autoFocus
          onSubmit={async (text) => {
            const saved = await onReply(text)
            if (saved) setReplying(false)
            return saved
          }}
          onCancel={() => setReplying(false)}
        />
      ) : (
        <UnstyledButton className="artifact-button is-filled" onClick={() => setReplying(true)}>
          Reply
        </UnstyledButton>
      )}
    </li>
  )
}
