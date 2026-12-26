import { useState, type ReactNode } from 'react'
import { Alert, Button, Text } from '@mantine/core'
import {
  skillLifecycleState,
  type SkillDetail,
  type SkillLifecycleAction,
  type SkillPublishIssue
} from '@ctxlayer/shared'
import { PublishBlockedError, skillLifecycle } from '../../lib/api'
import type { ConfirmOpts } from '../../lib/dialogs'
import { relativeTime } from '../../lib/time'
import { explain } from './helpers'
import { ReviewModal } from './ReviewModal'

/**
 * The single publish control for a skill, shared by the skill's page and the
 * editor: which actions apply to its state, the confirmations, and what came
 * back (blocked checks, warnings, errors). Returns the buttons and the
 * notices separately so each host can lay them out — the editor puts buttons
 * in its header and notices under it.
 *
 * `beforePublish` lets the editor flush unsaved edits first: publishing
 * copies the SAVED working copy, so a dirty editor would publish stale text.
 */
export function useLifecycleControl({
  detail,
  isAdmin,
  confirm,
  onChanged,
  beforePublish,
  showArchive = false
}: {
  detail: SkillDetail
  isAdmin: boolean
  confirm: (opts: ConfirmOpts) => Promise<boolean>
  onChanged: () => Promise<void> | void
  beforePublish?: () => Promise<boolean>
  showArchive?: boolean
}): { buttons: ReactNode; notices: ReactNode } {
  const [busy, setBusy] = useState<SkillLifecycleAction | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [blocked, setBlocked] = useState<SkillPublishIssue[]>([])
  const [warnings, setWarnings] = useState<SkillPublishIssue[]>([])
  const [info, setInfo] = useState<string | null>(null)
  const [reviewing, setReviewing] = useState(false)

  const state = skillLifecycleState(detail)
  const pending = detail.reviewState === 'pending'
  const needsReview = detail.publishNeedsReview
  const changes = state === 'published' && detail.hasUnpublishedChanges

  const run = async (action: SkillLifecycleAction) => {
    setError(null)
    setBlocked([])
    setWarnings([])
    setInfo(null)
    setBusy(action)
    try {
      if (action === 'publish' && beforePublish && !(await beforePublish())) {
        setError('Could not save your latest edits, so nothing was published.')
        return
      }
      const res = await skillLifecycle(detail.id, action)
      setWarnings(res.warnings)
      if (action === 'publish') {
        setInfo(
          res.outcome === 'pending'
            ? 'Sent for review. An admin will approve it before it goes live.'
            : 'Published — the org now gets this version.'
        )
      }
      await onChanged()
    } catch (err) {
      if (err instanceof PublishBlockedError) setBlocked(err.issues)
      else setError(explain(err))
    } finally {
      setBusy(null)
    }
  }

  const publish = async () => {
    // A direct publish reaches every user's agent — ask once. A request for
    // review does not go live, so it needs no confirmation.
    if (!needsReview) {
      const ok = await confirm({
        title: changes ? 'Publish these changes?' : 'Publish to the org?',
        message: changes
          ? 'Everyone in the org will get this version instead of the one published before.'
          : "This skill will appear in every user's agent skill list.",
        confirmLabel: 'Publish'
      })
      if (!ok) return
    }
    await run('publish')
  }

  const unpublish = async () => {
    const ok = await confirm({
      title: 'Unpublish this skill?',
      message: 'It goes back to a private draft and disappears from everyone else\'s agent.',
      confirmLabel: 'Unpublish',
      danger: true
    })
    if (ok) await run('unpublish')
  }

  const archive = async () => {
    const ok = await confirm({
      title: 'Archive this skill?',
      message:
        state === 'published'
          ? 'It is live now. Archiving removes it from every agent; you can restore it to a draft later.'
          : 'It is hidden from agents and lists; you can restore it to a draft later.',
      confirmLabel: 'Archive',
      danger: state === 'published'
    })
    if (ok) await run('archive')
  }

  const anyBusy = busy !== null
  const publishLabel = changes
    ? needsReview
      ? 'Request publish of changes'
      : 'Publish changes'
    : needsReview
      ? 'Request publish'
      : 'Publish to org'

  const buttons = !detail.canWrite ? null : (
    <>
      {state === 'archived' && (
        <Button size="xs" onClick={() => run('restore')} loading={busy === 'restore'} disabled={anyBusy}>
          Restore to draft
        </Button>
      )}
      {!pending && (state === 'draft' || changes) && (
        <Button
          size="xs"
          color="green"
          onClick={publish}
          loading={busy === 'publish'}
          disabled={anyBusy}
        >
          {publishLabel}
        </Button>
      )}
      {pending && isAdmin && (
        <Button size="xs" color="blue" onClick={() => setReviewing(true)} disabled={anyBusy}>
          Review request…
        </Button>
      )}
      {pending && (
        <Button
          size="xs"
          variant="default"
          onClick={() => run('withdraw')}
          loading={busy === 'withdraw'}
          disabled={anyBusy}
        >
          Withdraw request
        </Button>
      )}
      {state === 'published' && (
        <Button
          size="xs"
          variant="default"
          onClick={unpublish}
          loading={busy === 'unpublish'}
          disabled={anyBusy}
        >
          Unpublish
        </Button>
      )}
      {showArchive && state !== 'archived' && (
        <Button
          size="xs"
          variant="default"
          onClick={archive}
          loading={busy === 'archive'}
          disabled={anyBusy}
        >
          Archive
        </Button>
      )}
    </>
  )

  const notices = (
    <>
      {error && (
        <Alert color="red" variant="light" radius="sm" withCloseButton onClose={() => setError(null)}>
          {error}
        </Alert>
      )}
      {blocked.length > 0 && (
        <Alert color="red" variant="light" radius="sm" title="Not published">
          <IssueList issues={blocked} />
        </Alert>
      )}
      {info && (
        <Alert color="green" variant="light" radius="sm" withCloseButton onClose={() => setInfo(null)}>
          {info}
        </Alert>
      )}
      {warnings.length > 0 && (
        <Alert
          color="yellow"
          variant="light"
          radius="sm"
          title="Worth a look"
          withCloseButton
          onClose={() => setWarnings([])}
        >
          <IssueList issues={warnings} />
        </Alert>
      )}
      {detail.canWrite && detail.reviewState === 'rejected' && (
        <Alert
          color="red"
          variant="light"
          radius="sm"
          title="Your publish request was not approved"
          withCloseButton
          onClose={() => run('withdraw')}
        >
          {detail.reviewNote || 'No note was left. Edit the skill and request publish again.'}
        </Alert>
      )}
      {detail.canWrite && pending && (
        <Alert color="blue" variant="light" radius="sm">
          Awaiting admin review
          {detail.reviewRequestedAt ? ` (requested ${relativeTime(detail.reviewRequestedAt)})` : ''}.
          {state === 'published'
            ? ' The org keeps the published version until it is approved.'
            : ' It is not live yet.'}{' '}
          Edits you make now are not part of the request — withdraw and request again to include
          them.
        </Alert>
      )}
      {detail.canWrite && changes && !pending && (
        <Alert color="orange" variant="light" radius="sm">
          You have unpublished changes. The org still gets the version published
          {detail.publishedAt ? ` ${relativeTime(detail.publishedAt)}` : ' earlier'}; your edits stay
          private until you publish them.
        </Alert>
      )}
      {reviewing && (
        <ReviewModal
          skillId={detail.id}
          onClose={() => setReviewing(false)}
          onDecided={async () => {
            setReviewing(false)
            await onChanged()
          }}
        />
      )}
    </>
  )

  return { buttons, notices }
}

function IssueList({ issues }: { issues: SkillPublishIssue[] }) {
  return (
    <ul style={{ margin: 0, paddingLeft: 18 }}>
      {issues.map((issue, i) => (
        <li key={i}>
          <Text fz="sm" span>
            {issue.message}
          </Text>
        </li>
      ))}
    </ul>
  )
}

/** One line saying who can see the skill right now. */
export function lifecycleHint(detail: SkillDetail): string {
  const state = skillLifecycleState(detail)
  if (state === 'published') return 'Published — live to everyone in the org.'
  if (state === 'archived') return 'Archived — hidden from agents and from the org.'
  return 'Private draft — only you and admins can see it. Your own agent can load it with get_skill to test it.'
}
