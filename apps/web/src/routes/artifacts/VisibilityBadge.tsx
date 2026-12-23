import { Badge } from '@mantine/core'
import type { ArtifactSummary } from '@ctxlayer/shared'

type Sharing = Pick<ArtifactSummary, 'visibility' | 'level' | 'grantCount'>

/** Not open to the organization, nor shared with anyone by name. */
export const isPrivate = (a: Sharing) =>
  a.visibility === 'private' && a.level === 'owner' && !a.grantCount

export function VisibilityBadge({ artifact }: { artifact: Sharing }) {
  const [label, color] =
    artifact.visibility === 'org'
      ? ['Organization', 'green']
      : isPrivate(artifact)
        ? ['Private', 'gray']
        : artifact.level === 'owner'
          ? ['Shared by name', 'blue']
          : ['Shared with you', 'blue']
  return (
    <Badge size="sm" variant="light" style={{ flexShrink: 0 }} color={color}>
      {label}
    </Badge>
  )
}
