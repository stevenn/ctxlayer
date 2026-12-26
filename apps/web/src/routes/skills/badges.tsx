import { Badge, Group } from '@mantine/core'
import { skillLifecycleState, type SkillSummary } from '@ctxlayer/shared'

type LifecycleFields = Pick<
  SkillSummary,
  'status' | 'visibility' | 'reviewState' | 'hasUnpublishedChanges'
>

/**
 * The one lifecycle a person sees — Private draft / Published / Archived —
 * plus what is outstanding on it (a review request, unpublished edits).
 * Shared by the user list, the admin list, the skill's page and the editor so the
 * wording and colours never drift.
 */
export function LifecycleBadge({ skill }: { skill: LifecycleFields }) {
  const state = skillLifecycleState(skill)
  return (
    <Group gap={6} wrap="nowrap">
      {state === 'published' ? (
        <Badge color="green" variant="filled">
          Published
        </Badge>
      ) : state === 'archived' ? (
        <Badge color="gray" variant="light">
          Archived
        </Badge>
      ) : (
        <Badge color="yellow" variant="light">
          Private draft
        </Badge>
      )}
      {skill.reviewState === 'pending' && (
        <Badge color="blue" variant="light">
          In review
        </Badge>
      )}
      {skill.reviewState === 'rejected' && (
        <Badge color="red" variant="light">
          Not approved
        </Badge>
      )}
      {skill.reviewState !== 'pending' && skill.hasUnpublishedChanges && (
        <Badge color="orange" variant="light">
          Unpublished changes
        </Badge>
      )}
    </Group>
  )
}
