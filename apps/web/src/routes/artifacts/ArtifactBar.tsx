import { Link } from 'react-router-dom'
import { Menu, Text, UnstyledButton } from '@mantine/core'
import type { ArtifactDetail } from '@ctxlayer/shared'
import { BrandMark } from '../../components/brand-mark'
import { NotificationBell } from '../../components/notification-bell'
import { personLabel } from '../../lib/person'
import { relativeTime } from '../../lib/time'
import { CommentIcon, MoreIcon, ShareIcon } from './icons'
import { VersionsSubmenu } from './VersionsSubmenu'
import { isPrivate } from './VisibilityBadge'

/**
 * The bar above an artifact, outside the iframe, so the page cannot cover or
 * change it. It always carries ctxlayer's own name and mark: a reader must be able
 * to tell who hosts the page, and not take it for a page on another service. Its
 * menu says who owns and published the page; the rest follows the reader's level.
 */
export function ArtifactBar({
  artifact,
  previewRev,
  busy,
  commentsOpen,
  mentioned,
  savesData,
  onComments,
  onPreview,
  onRestore,
  onShare,
  onDelete
}: {
  artifact: ArtifactDetail
  /** An earlier version being looked at; null = the published one. */
  previewRev: string | null
  busy: boolean
  commentsOpen: boolean
  /** The reader is mentioned in a comment they have not seen. */
  mentioned: boolean
  /** The page keeps shared data, and this reader may change it. */
  savesData: boolean
  onComments: () => void
  onPreview: (revisionId: string | null) => void
  onRestore: (revisionId: string) => void
  onShare: () => void
  onDelete: () => void
}) {
  const isOwner = artifact.level === 'owner'
  const canEdit = isOwner || artifact.level === 'edit'
  const canComment = canEdit || artifact.level === 'comment'
  const fresh = artifact.comments?.new ?? 0

  return (
    <header className="artifact-bar">
      <Link to="/app/artifacts" className="artifact-home" aria-label="ctxlayer: all artifacts">
        <BrandMark size={18} />
        ctxlayer
      </Link>
      <h1 className="artifact-title" title={artifact.title}>
        {artifact.title}
      </h1>
      {/* The overlay catches the click that closes the menu: clicks inside the
          iframe never reach this document. */}
      <Menu
        position="bottom-start"
        width={270}
        radius="lg"
        shadow="md"
        withOverlay
        overlayProps={{ backgroundOpacity: 0 }}
      >
        <Menu.Target>
          <UnstyledButton className="artifact-button" aria-label="Page details and options">
            <MoreIcon />
          </UnstyledButton>
        </Menu.Target>
        <Menu.Dropdown>
          <Text fz="xs" c="dimmed" px="sm" py={6}>
            {details(artifact)}
            {savesData && ` ${SAVES_DATA}`}
          </Text>
          {canEdit && (
            <>
              <Menu.Divider />
              <VersionsSubmenu
                artifactId={artifact.id}
                currentRevId={artifact.currentRevId}
                selected={previewRev ?? artifact.currentRevId}
                onSelect={(rev) => onPreview(rev === artifact.currentRevId ? null : rev)}
              />
            </>
          )}
          {isOwner && (
            <Menu.Item color="red" onClick={onDelete}>
              Delete…
            </Menu.Item>
          )}
        </Menu.Dropdown>
      </Menu>
      {previewRev && (
        <div className="artifact-preview">
          <span>Earlier version</span>
          <UnstyledButton className="artifact-button" onClick={() => onPreview(null)}>
            Back to current
          </UnstyledButton>
          <UnstyledButton
            className="artifact-button"
            disabled={busy}
            onClick={() => onRestore(previewRev)}
          >
            Restore
          </UnstyledButton>
        </div>
      )}
      <div className="artifact-actions">
        {savesData && (
          <span className="artifact-saves" title={SAVES_DATA}>
            Saves with your name
          </span>
        )}
        {canComment && (
          <UnstyledButton
            className="artifact-button"
            aria-expanded={commentsOpen}
            aria-label={`Comments${fresh > 0 ? `, ${fresh} new` : ''}${mentioned ? ', you are mentioned' : ''}`}
            title={mentioned ? 'You are mentioned in a comment' : undefined}
            onClick={onComments}
          >
            <CommentIcon />
            <span className="artifact-button-label">Comments</span>
            {(mentioned || fresh > 0) && (
              <span className="artifact-count">{mentioned ? '@' : fresh}</span>
            )}
          </UnstyledButton>
        )}
        {isOwner && (
          <UnstyledButton
            className="artifact-button"
            aria-label={isPrivate(artifact) ? 'Share' : 'Shared: change sharing'}
            onClick={onShare}
          >
            <ShareIcon />
            <span className="artifact-button-label">
              {isPrivate(artifact) ? 'Share' : 'Shared'}
            </span>
          </UnstyledButton>
        )}
        <NotificationBell />
      </div>
    </header>
  )
}

const SAVES_DATA =
  'What you change on this page is saved with your name. Everyone who can open the page can see it.'

function details(a: ArtifactDetail): string {
  const { createdBy: owner, publishedBy } = a
  const who = owner
    ? `${personLabel(owner)}, a member of your organization`
    : 'a former member of your organization'
  // Someone with edit access can publish too, so say so when it was not the owner.
  const publisher =
    publishedBy && publishedBy.id !== owner?.id
      ? ` This version was published by ${personLabel(publishedBy)}.`
      : ''
  return `Hosted on ctxlayer. Owned by ${who}.${publisher} Updated ${relativeTime(a.updatedAt)}. ${sharingLine(a)}`
}

function sharingLine(a: ArtifactDetail): string {
  if (a.visibility === 'org') return 'Shared with the organization.'
  if (isPrivate(a)) return 'Private.'
  return a.level === 'owner' ? 'Shared with people or teams by name.' : 'Shared with you.'
}
