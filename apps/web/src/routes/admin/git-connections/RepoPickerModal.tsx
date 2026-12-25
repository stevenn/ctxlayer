import { useEffect, useMemo, useState } from 'react'
import { Alert, Badge, Checkbox, Group, Loader, ScrollArea, Stack, Text, TextInput } from '@mantine/core'
import type {
  AdminGitConnectionRow,
  GitAddReposResponse,
  GitDiscoverResponse,
  GitListedRepo
} from '@ctxlayer/shared'
import { FormModalShell } from '../../../components/form-modal-shell'
import { adminAddGitRepos, adminDiscoverGitRepos } from '../../../lib/api'
import { useBusyAction } from '../../../lib/use-busy'
import { explain } from '../git-sources/helpers'
import { discoveryFailureText, repoRefKey, repoRefLabel } from './discovery-text'

/** The server takes at most this many repositories in one go. */
const MAX_PICK = 50

/**
 * Pick repositories to mirror from what the connection can reach, instead of
 * pasting their addresses one by one.
 */
export function RepoPickerModal({
  row,
  onClose,
  onAdded
}: {
  row: AdminGitConnectionRow
  onClose: () => void
  onAdded: (result: GitAddReposResponse) => void
}) {
  const personal = row.readStrategy !== 'shared_bearer'
  const [listing, setListing] = useState<GitDiscoverResponse | null>(null)
  const [filter, setFilter] = useState('')
  const [picked, setPicked] = useState<Map<string, GitListedRepo>>(new Map())
  const [error, setError] = useState<string | null>(null)
  const { busy, run: withBusy } = useBusyAction({ explain, setError })

  useEffect(() => {
    let live = true
    adminDiscoverGitRepos(row.id).then(
      (r) => live && setListing(r),
      (err) => live && setError(explain(err))
    )
    return () => {
      live = false
    }
  }, [row.id])

  const repos = listing?.ok ? listing.repos : []
  const shown = useMemo(() => {
    const q = filter.trim().toLowerCase()
    return q ? repos.filter((r) => repoRefLabel(r).toLowerCase().includes(q)) : repos
  }, [repos, filter])

  const toggle = (r: GitListedRepo) =>
    setPicked((prev) => {
      const next = new Map(prev)
      const key = repoRefKey(r)
      if (next.has(key)) next.delete(key)
      else if (next.size < MAX_PICK) next.set(key, r)
      return next
    })

  const submit = () =>
    withBusy(async () => {
      const result = await adminAddGitRepos(row.id, {
        repos: [...picked.values()].map(({ owner, project, repo }) => ({ owner, project, repo }))
      })
      onAdded(result)
    }, 'Add')

  return (
    <FormModalShell
      title={`Add repositories to ${row.displayName}`}
      size="lg"
      error={error}
      busy={busy}
      submitLabel={picked.size > 1 ? `Add ${picked.size} repositories` : 'Add repository'}
      submitDisabled={picked.size === 0}
      onSubmit={submit}
      onClose={onClose}
    >
      {!listing && !error && (
        <Group gap="xs">
          <Loader size="xs" />
          <Text fz="sm" c="dimmed">
            Asking the provider what this connection can reach…
          </Text>
        </Group>
      )}
      {listing && !listing.ok && (
        <Alert color="yellow" variant="light" radius="sm">
          {discoveryFailureText(listing.reason, personal)}
        </Alert>
      )}
      {listing?.ok && (
        <Stack gap="xs">
          <Text fz="sm" c="dimmed">
            {listing.via === 'shared'
              ? 'Listed with the shared token'
              : 'Listed with your own connection — you see what your account can reach'}
            {listing.account ? ` (${listing.account})` : ''}. Each repository starts on its default
            branch; the folder and the rest can be changed on its page afterwards.
          </Text>
          {!listing.complete && (
            <Alert color="yellow" variant="light" radius="sm">
              Only the first {repos.length} are listed. Narrow the connection to one account
              (Discovery, on the Overview tab) to see the rest.
            </Alert>
          )}
          <TextInput
            aria-label="Filter repositories"
            placeholder="Filter…"
            value={filter}
            onChange={(e) => setFilter(e.currentTarget.value)}
          />
          <ScrollArea.Autosize mah={340} type="auto">
            <Stack gap={6}>
              {shown.map((r) => {
                const key = repoRefKey(r)
                return (
                  <Checkbox
                    key={key}
                    checked={r.added || picked.has(key)}
                    disabled={r.added || (!picked.has(key) && picked.size >= MAX_PICK)}
                    onChange={() => toggle(r)}
                    label={
                      <Group gap={6} wrap="nowrap">
                        <Text fz="sm">{repoRefLabel(r)}</Text>
                        {r.added && (
                          <Badge size="xs" color="green" variant="light">
                            already added
                          </Badge>
                        )}
                        {r.archived && (
                          <Badge size="xs" color="gray" variant="light">
                            archived
                          </Badge>
                        )}
                        {!r.private && (
                          <Badge size="xs" color="blue" variant="light">
                            public
                          </Badge>
                        )}
                      </Group>
                    }
                  />
                )
              })}
              {shown.length === 0 && (
                <Text fz="sm" c="dimmed">
                  {repos.length === 0 ? 'The provider listed no repositories.' : 'Nothing matches.'}
                </Text>
              )}
            </Stack>
          </ScrollArea.Autosize>
          {picked.size >= MAX_PICK && (
            <Text fz="xs" c="dimmed">
              {MAX_PICK} at a time. Add these, then pick more.
            </Text>
          )}
        </Stack>
      )}
    </FormModalShell>
  )
}
