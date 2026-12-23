import { useState, type ReactNode } from 'react'
import { Avatar, Badge, Group, Menu, Text, UnstyledButton } from '@mantine/core'
import type { ArtifactComment } from '@ctxlayer/shared'
import { personLabel } from '../../lib/person'
import { absDateTime, relativeTime } from '../../lib/time'
import { CommentEditor } from './CommentEditor'
import { MoreIcon } from './icons'
import { mentionPieces } from './mention-text'

/** One comment. The text is other people's: always shown as plain text. */
export function CommentItem({
  comment,
  isNew,
  busy,
  action,
  onEdit,
  onDraft,
  onDelete
}: {
  comment: ArtifactComment
  isNew: boolean
  busy: boolean
  /** Shown before the comment's own menu. */
  action?: ReactNode
  onEdit: (text: string, mentions: string[]) => Promise<boolean>
  onDraft: (writing: boolean) => void
  onDelete: () => void
}) {
  const [editing, setEditing] = useState(false)
  const name = comment.author ? personLabel(comment.author) : 'Former member'
  const notes = [
    comment.viaAgent && 'posted through an agent',
    comment.onEarlierVersion && 'on an earlier version',
    comment.editedAt && 'edited'
  ].filter(Boolean)
  return (
    <div>
      <Group gap={8} wrap="nowrap" mih={28}>
        {comment.deleted ? (
          <Text fz="sm" c="dimmed" fs="italic">
            Deleted comment
          </Text>
        ) : (
          <>
            <Avatar name={name} color="initials" size={24} radius="50%" aria-hidden />
            <Text fz="sm" fw={500} truncate>
              {name}
            </Text>
            <Text
              fz="xs"
              c="dimmed"
              title={absDateTime(comment.createdAt)}
              style={{ flexShrink: 0 }}
            >
              {relativeTime(comment.createdAt)}
            </Text>
            {comment.mentionsMe && (
              <Badge size="xs" style={{ flexShrink: 0 }} title="Mentions you">
                @you
              </Badge>
            )}
            {isNew && (
              <Badge size="xs" variant="light" style={{ flexShrink: 0 }}>
                New
              </Badge>
            )}
          </>
        )}
        <Group gap={0} ml="auto" wrap="nowrap">
          {action}
          {(comment.mine || comment.canDelete) && (
            <Menu position="bottom-end" radius="lg" shadow="md">
              <Menu.Target>
                <UnstyledButton
                  className="artifact-button"
                  aria-label={`Options for the comment by ${name}`}
                  disabled={busy}
                >
                  <MoreIcon />
                </UnstyledButton>
              </Menu.Target>
              <Menu.Dropdown>
                {comment.mine && <Menu.Item onClick={() => setEditing(true)}>Edit</Menu.Item>}
                {comment.canDelete && (
                  <Menu.Item color="red" onClick={onDelete}>
                    Delete…
                  </Menu.Item>
                )}
              </Menu.Dropdown>
            </Menu>
          )}
        </Group>
      </Group>
      {editing ? (
        <CommentEditor
          label="Change comment"
          submitLabel="Save"
          initial={comment.text}
          busy={busy}
          autoFocus
          mentioned={comment.mentions}
          onDraft={onDraft}
          onSubmit={async (text, mentions) => {
            const saved = await onEdit(text, mentions)
            if (saved) setEditing(false)
            return saved
          }}
          onCancel={() => setEditing(false)}
        />
      ) : (
        !comment.deleted && (
          <Text fz="sm" className="artifact-comment-text">
            {mentionPieces(comment.text, comment.mentions).map((piece, i) =>
              piece.mention ? (
                <span key={i} className="artifact-mention">
                  {piece.text}
                </span>
              ) : (
                piece.text
              )
            )}
          </Text>
        )
      )}
      {notes.length > 0 && (
        <Text fz="xs" c="dimmed" mt={2}>
          {notes.join(', ')}
        </Text>
      )}
    </div>
  )
}
