import { Menu, Text } from '@mantine/core'
import { fetchArtifactVersions } from '../../lib/api'
import { personLabel } from '../../lib/person'
import { absDateTime } from '../../lib/time'
import { useLoad } from '../../lib/use-load'
import { explain, formatBytes } from './helpers'

/**
 * Pick a version to look at. For those who may write only. Mounted with the
 * menu, so every opening reads the current list.
 */
export function VersionsSubmenu({
  artifactId,
  currentRevId,
  selected,
  onSelect
}: {
  artifactId: string
  currentRevId: string
  selected: string
  onSelect: (revisionId: string) => void
}) {
  const { data: versions, error } = useLoad(
    (s) => fetchArtifactVersions(artifactId, s),
    [artifactId],
    { explain }
  )
  return (
    <Menu.Sub>
      <Menu.Sub.Target>
        <Menu.Sub.Item>Versions{versions ? ` (${versions.length})` : ''}</Menu.Sub.Item>
      </Menu.Sub.Target>
      <Menu.Sub.Dropdown mah={360} style={{ overflowY: 'auto' }}>
        {error && (
          <Text fz="xs" c="red" p="xs">
            {error}
          </Text>
        )}
        {versions?.map((v) => (
          <Menu.Item
            key={v.id}
            onClick={() => onSelect(v.id)}
            fw={v.id === selected ? 600 : undefined}
          >
            {absDateTime(v.createdAt)}
            {v.id === currentRevId ? ' · current' : ''}
            <Text fz="xs" c="dimmed">
              {personLabel(v.author)} · {formatBytes(v.byteSize)}
            </Text>
          </Menu.Item>
        ))}
      </Menu.Sub.Dropdown>
    </Menu.Sub>
  )
}
