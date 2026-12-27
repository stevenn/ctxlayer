import { useState } from 'react'
import {
  Alert,
  Avatar,
  Button,
  Checkbox,
  Divider,
  Group,
  Modal,
  Select,
  Stack,
  Text,
  UnstyledButton
} from '@mantine/core'
import type { ArtifactDetail, ArtifactGrant, ArtifactGrantLevel } from '@ctxlayer/shared'
import { PersonSearch, type Person } from '../../components/person-search'
import {
  clearArtifactData,
  fetchArtifactGrants,
  fetchTeams,
  patchArtifact,
  removeArtifactGrant,
  setArtifactDataAccess,
  setArtifactGrant,
  transferArtifact
} from '../../lib/api'
import { personLabel } from '../../lib/person'
import { useBusyAction } from '../../lib/use-busy'
import { useLoad } from '../../lib/use-load'
import { explain } from './helpers'
import { CloseIcon } from './icons'
import { PublicLinkSection } from './PublicLinkSection'

const LEVELS: { value: ArtifactGrantLevel; label: string }[] = [
  { value: 'view', label: 'Can view' },
  { value: 'comment', label: 'Can comment' },
  { value: 'edit', label: 'Can edit' }
]

/**
 * Who can open an artifact, and who owns it. For its owner. Every
 * change applies at once; `onChanged` reloads the page's own details.
 */
export function SharingDialog({
  artifact,
  usesData,
  onChanged,
  onClose
}: {
  artifact: ArtifactDetail
  /** The page asked for its shared data. */
  usesData: boolean
  onChanged: () => Promise<unknown>
  onClose: () => void
}) {
  const { id } = artifact
  const [error, setError] = useState<string | null>(null)
  const [clearing, setClearing] = useState(false)
  const [newOwner, setNewOwner] = useState<Person | null>(null)
  const { busy, run } = useBusyAction({ explain, setError })
  const { data: grants, reload } = useLoad((s) => fetchArtifactGrants(id, s), [id], {
    explain,
    onError: setError
  })
  const { data: teams } = useLoad((s) => fetchTeams(s), [], { onError: () => {} })

  const org = artifact.visibility === 'org'
  const owner = artifact.createdBy
  const has = (kind: ArtifactGrant['kind']) =>
    (grants ?? []).filter((g) => g.kind === kind).map((g) => g.id)
  const freeTeams = (teams ?? []).filter((t) => !has('team').includes(t.id))

  const change = (label: string, action: () => Promise<unknown>) =>
    run(async () => {
      await action()
      await Promise.all([reload(), onChanged()])
    }, label)

  const give = (kind: ArtifactGrant['kind'], granteeId: string, level: ArtifactGrantLevel) =>
    change('Share', () => setArtifactGrant(id, kind, granteeId, level))

  // Not `change`: the caller may no longer read the grants afterwards.
  const transfer = (to: string) =>
    run(async () => {
      await transferArtifact(id, to)
      await onChanged()
      onClose()
    }, 'Transfer')

  return (
    <Modal opened onClose={onClose} title="Share this page" centered size="md" radius="lg">
      <Stack gap="md">
        {error && (
          <Alert color="red" variant="light" radius="sm">
            {error}
          </Alert>
        )}

        <Checkbox
          label="Everyone in the organization can view"
          description="They can find it in search. New versions are visible to them immediately."
          checked={org}
          disabled={busy}
          onChange={(e) => {
            const visibility = e.currentTarget.checked ? 'org' : 'private'
            void change('Share', () => patchArtifact(id, { visibility }))
          }}
        />

        <PersonSearch
          label="Add a person"
          actionLabel="Add"
          disabled={busy || !grants}
          exclude={[...has('user'), ...(owner ? [owner.id] : [])]}
          onPick={(u) => void give('user', u.id, 'view')}
        />
        {(teams?.length ?? 0) > 0 && (
          <Select
            size="sm"
            label="Add a team"
            placeholder={freeTeams.length ? 'Pick a team' : 'Every team has been added'}
            data={freeTeams.map((t) => ({ value: t.id, label: t.displayName }))}
            value={null}
            disabled={busy || !grants || freeTeams.length === 0}
            onChange={(teamId) => teamId && void give('team', teamId, 'view')}
            searchable
          />
        )}

        <Stack gap={0} role="list" aria-label="People and teams with access">
          <Row name={owner ? personLabel(owner) : 'No owner'} detail={owner?.email}>
            <Text fz="sm" c="dimmed">
              Owner
            </Text>
          </Row>
          {grants?.map((g) => {
            const name = g.name || g.email || g.id
            return (
              <Row
                key={`${g.kind}:${g.id}`}
                name={name}
                detail={g.kind === 'team' ? 'Team' : g.email}
              >
                <Select
                  size="xs"
                  radius="md"
                  variant="filled"
                  w={130}
                  aria-label={`Access for ${name}`}
                  data={LEVELS}
                  value={g.level}
                  allowDeselect={false}
                  disabled={busy}
                  onChange={(level) =>
                    level && void give(g.kind, g.id, level as ArtifactGrantLevel)
                  }
                />
                <UnstyledButton
                  className="artifact-button"
                  disabled={busy}
                  aria-label={`Remove ${name}`}
                  onClick={() => void change('Remove', () => removeArtifactGrant(id, g.kind, g.id))}
                >
                  <CloseIcon />
                </UnstyledButton>
              </Row>
            )
          })}
        </Stack>
        <Text fz="xs" c="dimmed">
          People who can comment see all comments. People who can edit also publish and restore
          versions. Someone who is mentioned in a comment can comment from then on. Only you can
          remove people, share with teams or delete the page.
        </Text>

        {artifact.publicAccess && (
          <>
            <Divider />
            <PublicLinkSection artifact={artifact} busy={busy} change={change} />
          </>
        )}

        {(usesData || artifact.data?.any || artifact.data?.open) && (
          <>
            <Divider />
            <Checkbox
              label="Everyone who can view can also change its data"
              description="This page saves what people fill in, with their names. Otherwise only people who can comment or edit can change that."
              checked={artifact.data?.open ?? false}
              disabled={busy}
              onChange={(e) => {
                const open = e.currentTarget.checked
                void change('Share', () => setArtifactDataAccess(id, open))
              }}
            />
            {artifact.data?.any &&
              (clearing ? (
                <Group justify="flex-end" gap="xs">
                  <Text fz="sm" style={{ flex: 1 }}>
                    Remove everything people filled in? This cannot be undone.
                  </Text>
                  <Button size="xs" variant="default" onClick={() => setClearing(false)}>
                    Cancel
                  </Button>
                  <Button
                    size="xs"
                    color="red"
                    disabled={busy}
                    onClick={() =>
                      void change('Clear', () => clearArtifactData(id)).then(() =>
                        setClearing(false)
                      )
                    }
                  >
                    Clear
                  </Button>
                </Group>
              ) : (
                <Button
                  size="xs"
                  variant="default"
                  style={{ alignSelf: 'flex-start' }}
                  onClick={() => setClearing(true)}
                >
                  Clear all data…
                </Button>
              ))}
          </>
        )}

        <Divider />
        {newOwner ? (
          <Stack gap="xs">
            <Text fz="sm">
              Make {newOwner.name || newOwner.email} the owner?{' '}
              {owner ? `${personLabel(owner)} keeps edit access. ` : ''}
              {artifact.isPublic ? 'The public link stops working. ' : ''}
              Only the new owner or an admin can reverse this.
            </Text>
            <Group justify="flex-end" gap="xs">
              <Button size="xs" variant="default" onClick={() => setNewOwner(null)}>
                Cancel
              </Button>
              <Button
                size="xs"
                color="red"
                disabled={busy}
                onClick={() => void transfer(newOwner.id)}
              >
                Transfer
              </Button>
            </Group>
          </Stack>
        ) : (
          <PersonSearch
            label="Transfer ownership"
            actionLabel="Make owner"
            disabled={busy}
            exclude={owner ? [owner.id] : []}
            onPick={setNewOwner}
          />
        )}
      </Stack>
    </Modal>
  )
}

function Row({
  name,
  detail,
  children
}: {
  name: string
  detail?: string | null
  children: React.ReactNode
}) {
  return (
    <Group role="listitem" justify="space-between" wrap="nowrap" py={8}>
      <Avatar name={name} color="initials" size={30} radius="50%" aria-hidden />
      <div style={{ minWidth: 0, flex: 1 }}>
        <Text fz="sm" truncate>
          {name}
        </Text>
        {detail && detail !== name && (
          <Text fz="xs" c="dimmed" truncate>
            {detail}
          </Text>
        )}
      </div>
      <Group gap={4} wrap="nowrap" style={{ flexShrink: 0 }}>
        {children}
      </Group>
    </Group>
  )
}
