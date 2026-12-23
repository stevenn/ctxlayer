import { Link } from 'react-router-dom'
import { Menu, Text, UnstyledButton } from '@mantine/core'
import type { ArtifactDetail } from '@ctxlayer/shared'
import { BrandMark } from '../../components/brand-mark'
import { personLabel } from '../../lib/person'
import { relativeTime } from '../../lib/time'
import { VersionsSubmenu } from './VersionsSubmenu'
import { isPrivate } from './VisibilityBadge'

/**
 * The one piece of ctxlayer UI over an artifact: a small corner pill. It says
 * who hosts the page, and its menu says who owns and published it, and holds the
 * controls that the reader's level allows. It sits outside the iframe, so the page
 * cannot cover or change it.
 */
export function ArtifactPill({
  artifact,
  previewRev,
  busy,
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
  onComments: () => void
  onPreview: (revisionId: string | null) => void
  onRestore: (revisionId: string) => void
  onShare: () => void
  onDelete: () => void
}) {
  const { createdBy: owner, publishedBy } = artifact
  // Someone with edit access can publish too, so say so when it was not the owner.
  const publisher = publishedBy && publishedBy.id !== owner?.id ? publishedBy : null
  const isOwner = artifact.level === 'owner'
  const canEdit = isOwner || artifact.level === 'edit'
  const canComment = canEdit || artifact.level === 'comment'
  const fresh = artifact.comments?.new ?? 0

  // The overlay catches the click that closes the menu: clicks inside the iframe
  // never reach this document.
  return (
    <Menu position="top-end" width={250} withOverlay overlayProps={{ backgroundOpacity: 0 }}>
      <Menu.Target>
        <UnstyledButton
          className="artifact-pill"
          aria-label={`Hosted on ctxlayer: page details${fresh > 0 ? `, ${newComments(fresh)}` : ''}`}
        >
          <BrandMark size={14} />
          {busy ? 'Working…' : previewRev ? 'Earlier version' : 'Hosted on ctxlayer'}
          {fresh > 0 && <span className="artifact-pill-new">{newComments(fresh)}</span>}
        </UnstyledButton>
      </Menu.Target>
      <Menu.Dropdown>
        <div style={{ padding: '6px 12px 8px' }}>
          <Text fz="sm" fw={600} lineClamp={2}>
            {artifact.title}
          </Text>
          <Text fz="xs" c="dimmed">
            Owned by{' '}
            {owner
              ? `${personLabel(owner)}, a member of your organization`
              : 'a former member of your organization'}
            .{publisher ? ` This version was published by ${personLabel(publisher)}.` : ''} Updated{' '}
            {relativeTime(artifact.updatedAt)}. {sharingLine(artifact)}
          </Text>
        </div>
        <Menu.Divider />
        {previewRev && (
          <>
            <Menu.Item onClick={() => onPreview(null)}>Back to current version</Menu.Item>
            <Menu.Item onClick={() => onRestore(previewRev)}>Restore this version</Menu.Item>
            <Menu.Divider />
          </>
        )}
        {canComment && (
          <Menu.Item onClick={onComments}>Comments{fresh > 0 ? ` (${fresh} new)` : ''}</Menu.Item>
        )}
        {isOwner && <Menu.Item onClick={onShare}>Share…</Menu.Item>}
        {canEdit && (
          <>
            <VersionsSubmenu
              artifactId={artifact.id}
              currentRevId={artifact.currentRevId}
              selected={previewRev ?? artifact.currentRevId}
              onSelect={(rev) => onPreview(rev === artifact.currentRevId ? null : rev)}
            />
            {isOwner && (
              <Menu.Item color="red" onClick={onDelete}>
                Delete…
              </Menu.Item>
            )}
            <Menu.Divider />
          </>
        )}
        <Menu.Item component={Link} to="/app/artifacts">
          All artifacts
        </Menu.Item>
      </Menu.Dropdown>
    </Menu>
  )
}

const newComments = (n: number) => `${n} new comment${n === 1 ? '' : 's'}`

function sharingLine(a: ArtifactDetail): string {
  if (a.visibility === 'org') return 'Shared with the organization.'
  if (isPrivate(a)) return 'Private.'
  return a.level === 'owner' ? 'Shared with people or teams by name.' : 'Shared with you.'
}
