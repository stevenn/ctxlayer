import { useState } from 'react'
import { Button, Group, Stack, Text } from '@mantine/core'
import type { ArtifactDetail } from '@ctxlayer/shared'
import { CopyableValue } from '../../components/copyable-value'
import { removeArtifactPublicLink, setArtifactPublicLink } from '../../lib/api'
import { absDateTime } from '../../lib/time'

/**
 * The public link of a page, in its sharing dialog. The link shows one version, and
 * the owner decides here when it shows a newer one. Making and removing it are
 * confirmed: what is public can be copied, and a removed address does not come back.
 */
export function PublicLinkSection({
  artifact,
  busy,
  change
}: {
  artifact: ArtifactDetail
  busy: boolean
  change: (label: string, action: () => Promise<unknown>) => Promise<unknown>
}) {
  const [asking, setAsking] = useState(false)
  const link = artifact.publicAccess?.link ?? null
  const behind =
    !!link && (link.revisionId !== artifact.currentRevId || link.title !== artifact.title)

  const show = () => setArtifactPublicLink(artifact.id, artifact.currentRevId)
  const confirmed = (label: string, action: () => Promise<unknown>) =>
    void change(label, action).then(() => setAsking(false))

  return (
    <Stack gap="xs" role="group" aria-label="Public link">
      {link ? (
        <>
          <CopyableValue
            label="Public link: anyone can open it, without signing in"
            value={link.url}
          />
          <Text fz="xs" c="dimmed">
            Shows the version of {absDateTime(link.revisionCreatedAt)}.{' '}
            {behind
              ? 'The page has changed since. Visitors do not see that.'
              : 'New versions are not public until you update it here.'}
          </Text>
        </>
      ) : (
        <div>
          <Text fz="sm">Public link</Text>
          <Text fz="xs" c="dimmed">
            Lets anyone open this version of the page, without signing in.
          </Text>
        </div>
      )}
      {asking ? (
        <>
          <Text fz="sm">
            {link
              ? 'Remove the public link? The address stops working for good. A new link gets another address.'
              : 'Put this version on the internet? Anyone with the link can read it and copy it, including text in the source that the page does not show. Comments and saved data are not included.'}
          </Text>
          <Group justify="flex-end" gap="xs">
            <Button size="xs" variant="default" onClick={() => setAsking(false)}>
              Cancel
            </Button>
            {link ? (
              <Button
                size="xs"
                color="red"
                disabled={busy}
                onClick={() => confirmed('Remove', () => removeArtifactPublicLink(artifact.id))}
              >
                Remove link
              </Button>
            ) : (
              <Button size="xs" disabled={busy} onClick={() => confirmed('Make public', show)}>
                Make public
              </Button>
            )}
          </Group>
        </>
      ) : (
        <Group gap="xs">
          {behind && (
            <Button size="xs" disabled={busy} onClick={() => void change('Update', show)}>
              Make current version public
            </Button>
          )}
          <Button size="xs" variant="default" disabled={busy} onClick={() => setAsking(true)}>
            {link ? 'Remove public link…' : 'Create public link…'}
          </Button>
        </Group>
      )}
    </Stack>
  )
}
