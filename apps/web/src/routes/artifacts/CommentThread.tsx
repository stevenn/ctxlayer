import { useEffect, useRef, useState } from 'react'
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
  active,
  onPage,
  onShow,
  busy,
  onReply,
  onEdit,
  onDraft,
  onDelete,
  onResolve
}: {
  thread: ArtifactCommentThread
  isNew: (comment: ArtifactComment) => boolean
  /** Set when this is the thread to bring into view. */
  active: object | null
  /** Whether its text is on the page now. Null when that is not known. */
  onPage: boolean | null
  onShow: () => void
  busy: boolean
  onReply: (text: string, mentions: string[]) => Promise<boolean>
  onEdit: (commentId: string, text: string, mentions: string[]) => Promise<boolean>
  /** For each reply or edit in this thread: whether it is being written. */
  onDraft: (writing: boolean) => void
  onDelete: (commentId: string) => void
  onResolve: (resolved: boolean) => void
}) {
  const [replying, setReplying] = useState(false)
  const resolved = !!thread.resolvedAt
  const self = useRef<HTMLLIElement>(null)
  useEffect(() => {
    if (active) self.current?.scrollIntoView({ block: 'nearest' })
  }, [active])
  const item = (comment: ArtifactComment, action?: React.ReactNode) => (
    <CommentItem
      key={comment.id}
      comment={comment}
      isNew={isNew(comment)}
      busy={busy}
      action={action}
      onEdit={(text, mentions) => onEdit(comment.id, text, mentions)}
      onDraft={onDraft}
      onDelete={() => onDelete(comment.id)}
    />
  )
  const resolveLabel = resolved ? 'Reopen' : 'Resolve'
  return (
    <li ref={self} className={`artifact-thread${active ? ' is-active' : ''}`}>
      {thread.quote && (
        <UnstyledButton
          className="artifact-quote"
          title="Show on the page"
          disabled={resolved || !onPage}
          onClick={onShow}
        >
          {thread.quote.text}
        </UnstyledButton>
      )}
      {thread.quote && !resolved && onPage === false && (
        <Text fz="xs" c="dimmed">
          This text is not in the version you are looking at.
        </Text>
      )}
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
          onDraft={onDraft}
          onSubmit={async (text, mentions) => {
            const saved = await onReply(text, mentions)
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
