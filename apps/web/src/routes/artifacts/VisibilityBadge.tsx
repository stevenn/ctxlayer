import { Badge } from '@mantine/core'
import type { ArtifactVisibility } from '@ctxlayer/shared'

export function VisibilityBadge({ visibility }: { visibility: ArtifactVisibility }) {
  return visibility === 'org' ? (
    <Badge size="sm" variant="light" style={{ flexShrink: 0 }} color="green">
      Shared
    </Badge>
  ) : (
    <Badge size="sm" variant="light" style={{ flexShrink: 0 }} color="gray">
      Private
    </Badge>
  )
}
