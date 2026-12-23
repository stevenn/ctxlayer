import { useState } from 'react'
import { Badge, Button, Group, Text } from '@mantine/core'
import type { ArtifactComment } from '@ctxlayer/shared'
import { personLabel } from '../../lib/person'
import { absDateTime, relativeTime } from '../../lib/time'
import { CommentEditor } from './CommentEditor'

/** One comment. The text is other people's: always shown as plain text. */
export function CommentItem({
  comment,
  isNew,
  isReply,
  busy,
  onEdit,
  onDelete
}: {
  comment: ArtifactComment
  isNew: boolean
  isReply: boolean
  busy: boolean
  onEdit: (text: string) => Promise<boolean>
  onDelete: () => void
}) {
  const [editing, setEditing] = useState(false)
  if (comment.deleted) {
    return (
      <Text fz="sm" c="dimmed" fs="italic">
        Deleted comment
      </Text>
    )
  }
  const notes = [
    comment.viaAgent && 'posted through an agent',
    comment.onEarlierVersion && 'on an earlier version',
    comment.editedAt && 'edited'
  ].filter(Boolean)
  return (
    <div className={isReply ? 'artifact-reply' : undefined}>
      <Group gap={6} wrap="wrap">
        <Text fz="sm" fw={600}>
          {comment.author ? personLabel(comment.author) : 'Former member'}
        </Text>
        <Text fz="xs" c="dimmed" title={absDateTime(comment.createdAt)}>
          {relativeTime(comment.createdAt)}
        </Text>
        {isNew && (
          <Badge size="xs" variant="light">
            New
          </Badge>
        )}
      </Group>
      {notes.length > 0 && (
        <Text fz="xs" c="dimmed">
          {notes.join(', ')}
        </Text>
      )}
      {editing ? (
        <CommentEditor
          label="Change comment"
          submitLabel="Save"
          initial={comment.text}
          busy={busy}
          onSubmit={async (text) => {
            const saved = await onEdit(text)
            if (saved) setEditing(false)
            return saved
          }}
          onCancel={() => setEditing(false)}
        />
      ) : (
        <>
          <Text fz="sm" className="artifact-comment-text">
            {comment.text}
          </Text>
          {/* The buttons' own padding, so that their text lines up. */}
          <Group gap={4} ml={-7}>
            {comment.mine && (
              <Button
                size="compact-xs"
                variant="subtle"
                color="gray"
                disabled={busy}
                onClick={() => setEditing(true)}
              >
                Edit
              </Button>
            )}
            {comment.canDelete && (
              <Button
                size="compact-xs"
                variant="subtle"
                color="gray"
                disabled={busy}
                onClick={onDelete}
              >
                Delete
              </Button>
            )}
          </Group>
        </>
      )}
    </div>
  )
}
