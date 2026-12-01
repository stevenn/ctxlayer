import { useMemo, useState } from 'react'
import { Alert, Button, Group, Modal, SegmentedControl, Stack, Text, Textarea } from '@mantine/core'
import { decideSkillReview, fetchSkillReview } from '../../lib/api'
import { personLabel } from '../../lib/person'
import { relativeTime } from '../../lib/time'
import { useBusyAction } from '../../lib/use-busy'
import { useLoad } from '../../lib/use-load'
import { explain } from './helpers'

/**
 * Admin review of a publish request. Shows the candidate exactly as it was
 * filed (not the author's working copy, which may have moved on) beside the
 * copy that is live now; approving promotes that candidate.
 */
export function ReviewModal({
  skillId,
  onClose,
  onDecided
}: {
  skillId: string
  onClose: () => void
  onDecided: () => void
}) {
  const { data, error: loadError } = useLoad((signal) => fetchSkillReview(skillId, signal), [skillId], {
    explain
  })
  const [view, setView] = useState<'candidate' | 'published'>('candidate')
  const [note, setNote] = useState('')
  const [error, setError] = useState<string | null>(null)
  const { busy, run } = useBusyAction({ explain, setError })

  // Lines of the candidate that the live copy does not have — a cheap
  // "what is new" highlight, not a full diff.
  const liveLines = useMemo(
    () => new Set((data?.publishedMd ?? '').split('\n').map((l) => l.trim())),
    [data]
  )

  const decide = (decision: 'approve' | 'reject') =>
    run(
      async () => {
        await decideSkillReview(skillId, { decision, note: note.trim() || undefined })
        onDecided()
      },
      decision === 'approve' ? 'Approve' : 'Reject'
    )

  const isUpdate = data?.publishedMd != null
  const shown = view === 'candidate' ? (data?.candidateMd ?? '') : (data?.publishedMd ?? '')

  return (
    <Modal opened onClose={onClose} title="Review publish request" size="xl">
      <Stack gap="sm">
        {(loadError || error) && (
          <Alert color="red" variant="light" radius="sm">
            {loadError ?? error}
          </Alert>
        )}
        {!data && !loadError && <Text c="dimmed">Loading…</Text>}
        {data && (
          <>
            <div>
              <Text fw={600}>{data.title}</Text>
              <Text fz="sm" c="dimmed">
                {data.description}
              </Text>
              {data.triggerText.trim() && (
                <Text fz="xs" c="dimmed" mt={4}>
                  Trigger hints: {data.triggerText}
                </Text>
              )}
              <Text fz="xs" c="dimmed" mt={4}>
                Requested by {personLabel(data.requestedBy)}
                {data.requestedAt ? ` · ${relativeTime(data.requestedAt)}` : ''} ·{' '}
                {isUpdate ? 'changes to a published skill' : 'first publish'}
              </Text>
            </div>
            <Text fz="xs" c="dimmed">
              Approving puts this text in every user's agent skill list. Title, description and
              trigger hints are published as shown above.
            </Text>
            {isUpdate && (
              <SegmentedControl
                size="xs"
                value={view}
                onChange={(v) => setView(v as 'candidate' | 'published')}
                data={[
                  { value: 'candidate', label: 'Proposed' },
                  { value: 'published', label: 'Live now' }
                ]}
              />
            )}
            <pre
              style={{
                margin: 0,
                padding: 12,
                maxHeight: '45vh',
                overflow: 'auto',
                whiteSpace: 'pre-wrap',
                fontSize: 12,
                border: '1px solid var(--border)',
                borderRadius: 'var(--radius-sm)'
              }}
            >
              {shown.split('\n').map((line, i) => (
                <div
                  key={i}
                  style={
                    isUpdate && view === 'candidate' && line.trim() && !liveLines.has(line.trim())
                      ? { background: 'var(--mantine-color-green-light)' }
                      : undefined
                  }
                >
                  {line || ' '}
                </div>
              ))}
            </pre>
            {isUpdate && view === 'candidate' && (
              <Text fz="xs" c="dimmed">
                Highlighted lines are new or changed compared with the live copy.
              </Text>
            )}
            <Textarea
              label="Note to the author"
              description="Shown with a rejection."
              value={note}
              onChange={(e) => setNote(e.currentTarget.value)}
              minRows={2}
              maxLength={1000}
              disabled={busy}
            />
            <Group justify="flex-end">
              <Button size="xs" variant="default" onClick={onClose} disabled={busy}>
                Close
              </Button>
              <Button
                size="xs"
                variant="default"
                color="red"
                onClick={() => decide('reject')}
                loading={busy}
              >
                Reject
              </Button>
              <Button size="xs" color="green" onClick={() => decide('approve')} loading={busy}>
                Approve and publish
              </Button>
            </Group>
          </>
        )}
      </Stack>
    </Modal>
  )
}
