import { Link } from 'react-router-dom'
import { Menu, Text, UnstyledButton } from '@mantine/core'
import type { ArtifactDetail } from '@ctxlayer/shared'
import { BrandMark } from '../../components/brand-mark'
import { personLabel } from '../../lib/person'
import { relativeTime } from '../../lib/time'
import { VersionsSubmenu } from './VersionsSubmenu'

/**
 * The one piece of ctxlayer UI over an artifact: a small corner pill. It says
 * who hosts the page, and its menu says who published it and holds the owner's
 * controls. It sits outside the iframe, so the page cannot cover or change it.
 */
export function ArtifactPill({
  artifact,
  previewRev,
  busy,
  onPreview,
  onRestore,
  onToggleShared,
  onDelete
}: {
  artifact: ArtifactDetail
  /** An earlier version being looked at; null = the published one. */
  previewRev: string | null
  busy: boolean
  onPreview: (revisionId: string | null) => void
  onRestore: (revisionId: string) => void
  onToggleShared: () => void
  onDelete: () => void
}) {
  const shared = artifact.visibility === 'org'

  // The overlay catches the click that closes the menu: clicks inside the iframe
  // never reach this document.
  return (
    <Menu position="top-end" width={250} withOverlay overlayProps={{ backgroundOpacity: 0 }}>
      <Menu.Target>
        <UnstyledButton className="artifact-pill" aria-label="Hosted on ctxlayer: page details">
          <BrandMark size={14} />
          {busy ? 'Working…' : previewRev ? 'Earlier version' : 'Hosted on ctxlayer'}
        </UnstyledButton>
      </Menu.Target>
      <Menu.Dropdown>
        <div style={{ padding: '6px 12px 8px' }}>
          <Text fz="sm" fw={600} lineClamp={2}>
            {artifact.title}
          </Text>
          <Text fz="xs" c="dimmed">
            Published by{' '}
            {artifact.createdBy
              ? `${personLabel(artifact.createdBy)}, a member of your organization`
              : 'a former member of your organization'}
            . Updated {relativeTime(artifact.updatedAt)}.{' '}
            {shared ? 'Shared with the organization.' : 'Private.'}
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
        {artifact.canWrite && (
          <>
            <Menu.Item onClick={onToggleShared}>
              {shared ? 'Make private' : 'Share with organization…'}
            </Menu.Item>
            <VersionsSubmenu
              artifactId={artifact.id}
              currentRevId={artifact.currentRevId}
              selected={previewRev ?? artifact.currentRevId}
              onSelect={(rev) => onPreview(rev === artifact.currentRevId ? null : rev)}
            />
            <Menu.Item color="red" onClick={onDelete}>
              Delete…
            </Menu.Item>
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
