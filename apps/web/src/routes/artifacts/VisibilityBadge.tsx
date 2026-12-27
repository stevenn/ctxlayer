import { Badge } from '@mantine/core'
import type { ArtifactSummary } from '@ctxlayer/shared'

type Sharing = Pick<ArtifactSummary, 'visibility' | 'level' | 'grantCount' | 'isPublic'>

/** Not open to the public or the organization, nor shared with anyone by name. */
export const isPrivate = (a: Sharing) =>
  a.visibility === 'private' && a.level === 'owner' && !a.grantCount && !a.isPublic

export function VisibilityBadge({ artifact }: { artifact: Sharing }) {
  const [label, color] = artifact.isPublic
    ? ['Public link', 'orange']
    : artifact.visibility === 'org'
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
