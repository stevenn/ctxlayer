import { useEffect, useMemo, useState } from 'react'
import { Group, Select, Stack, Switch, TextInput } from '@mantine/core'
import type {
  AdminGitSourceRow,
  GitSyncInterval,
  ProductRef,
  UpdateGitSourceRequest
} from '@ctxlayer/shared'
import { SaveBar } from '../../../components/detail-page'
import { INTERVAL_OPTIONS, repoLabel } from './helpers'

interface SetupValues {
  displayName: string
  branch: string
  pathPrefix: string
  folderRoot: string
  productId: string | null
  syncInterval: GitSyncInterval
  enabled: boolean
}

function fromRow(row: AdminGitSourceRow): SetupValues {
  return {
    displayName: row.displayName,
    branch: row.branch,
    pathPrefix: row.pathPrefix,
    folderRoot: row.folderRoot,
    productId: row.productId,
    syncInterval: row.syncInterval,
    enabled: row.enabled
  }
}

/** Which part of the repo is mirrored, where it lands, and how often. */
export function SetupForm({
  row,
  products,
  busy,
  onSave
}: {
  row: AdminGitSourceRow
  products: ProductRef[] | null
  busy: boolean
  onSave: (patch: UpdateGitSourceRequest) => void
}) {
  const base = useMemo(() => fromRow(row), [row])
  const baseKey = JSON.stringify(base)
  const [v, setV] = useState<SetupValues>(base)
  // Follow the server row only when one of THESE fields changes there, so a
  // save on another tab does not wipe an edit in progress here.
  // Keyed on the serialised fields (`base` is a new object on every reload).
  useEffect(() => setV(JSON.parse(baseKey)), [baseKey])
  const set = (patch: Partial<SetupValues>) => setV((cur) => ({ ...cur, ...patch }))
  const dirty = JSON.stringify(v) !== baseKey

  return (
    <Stack gap="sm">
      <TextInput
        label="Name"
        value={v.displayName}
        onChange={(e) => set({ displayName: e.currentTarget.value })}
      />
      <TextInput
        label="Repository"
        value={repoLabel(row)}
        disabled
        description="Fixed. To mirror another repository, add it as its own entry."
      />
      <Group grow align="flex-start">
        <TextInput
          label="Branch"
          placeholder="the repository's default"
          description="Blank follows the repository's default branch. Case-sensitive."
          value={v.branch}
          onChange={(e) => set({ branch: e.currentTarget.value })}
        />
        <TextInput
          label="Folder in the repository"
          placeholder="the whole repository"
          description="Only Markdown under this folder is mirrored."
          value={v.pathPrefix}
          onChange={(e) => set({ pathPrefix: e.currentTarget.value })}
        />
      </Group>
      <TextInput
        label="Folder in the doc library"
        description="Where the mirrored docs appear in ctxlayer."
        value={v.folderRoot}
        onChange={(e) => set({ folderRoot: e.currentTarget.value })}
      />
      <Select
        label="Product"
        placeholder="None"
        description="Mirrored docs get this product's tag. Changing it re-tags and re-indexes all of them."
        data={(products ?? []).map((p) => ({ value: p.id, label: p.displayName }))}
        value={v.productId}
        onChange={(productId) => set({ productId })}
        clearable
        searchable
      />
      <Select
        label="Check for changes"
        data={INTERVAL_OPTIONS}
        value={v.syncInterval}
        onChange={(val) => val && set({ syncInterval: val as GitSyncInterval })}
        allowDeselect={false}
      />
      <Switch
        label="Enabled"
        description="When off, nothing is fetched and nothing is sent back."
        checked={v.enabled}
        onChange={(e) => set({ enabled: e.currentTarget.checked })}
      />
      <SaveBar dirty={dirty} busy={busy} onSave={() => onSave(v)} onReset={() => setV(base)} />
    </Stack>
  )
}
