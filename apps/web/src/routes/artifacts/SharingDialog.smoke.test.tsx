import { MantineProvider } from '@mantine/core'
import type { ArtifactDetail } from '@ctxlayer/shared'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({
  accountIdOf: vi.fn(),
  clearArtifactData: vi.fn(),
  setArtifactDataAccess: vi.fn(),
  fetchArtifactGrants: vi.fn(),
  fetchTeams: vi.fn(),
  patchArtifact: vi.fn(),
  removeArtifactGrant: vi.fn(),
  removeArtifactPublicLink: vi.fn(),
  setArtifactPublicLink: vi.fn(),
  fetchPeople: vi.fn(),
  setArtifactGrant: vi.fn(),
  transferArtifact: vi.fn()
}))
vi.mock('../../lib/api', () => api)

import { resetPeople } from '../../lib/use-people-search'
import { SharingDialog } from './SharingDialog'

const artifact = {
  id: 'a1',
  visibility: 'private',
  level: 'owner',
  createdBy: { id: 'u1', email: 'ann@example.com', name: 'Ann' }
} as ArtifactDetail
const onChanged = vi.fn().mockResolvedValue(undefined)
const onClose = vi.fn()

const show = (a: ArtifactDetail) =>
  render(
    <MantineProvider>
      <SharingDialog artifact={a} usesData={false} onChanged={onChanged} onClose={onClose} />
    </MantineProvider>
  )

beforeEach(() => {
  vi.clearAllMocks()
  api.fetchArtifactGrants.mockResolvedValue([
    { kind: 'user', id: 'u2', name: 'Ben', email: 'ben@example.com', level: 'view' }
  ])
  api.fetchTeams.mockResolvedValue([])
  api.fetchPeople.mockResolvedValue([
    { id: 'u1', email: 'ann@example.com' },
    { id: 'u2', email: 'ben@example.com' },
    { id: 'u3', email: 'cas@example.com' },
    { id: null, email: 'dee@example.com', name: 'Dee' }
  ])
  api.accountIdOf.mockImplementation(async (p: { id: string | null }) => p.id ?? 'new')
  for (const f of ['patchArtifact', 'removeArtifactGrant', 'setArtifactGrant', 'transferArtifact'])
    api[f as 'patchArtifact'].mockResolvedValue(undefined)
  resetPeople()
  show(artifact)
})

it('adds a person to view, offering only people without access', async () => {
  await screen.findByText('Ben')
  const search = (value: string) =>
    fireEvent.change(screen.getByLabelText('Add a person'), { target: { value } })
  search('c')
  await screen.findByLabelText('Add cas@example.com')
  for (const other of ['ann', 'ben']) {
    search(other)
    expect(screen.queryByLabelText(`Add ${other}@example.com`)).toBeNull()
  }
  search('c')
  fireEvent.click(screen.getByLabelText('Add cas@example.com'))
  await waitFor(() => expect(onChanged).toHaveBeenCalled())
  expect(api.setArtifactGrant).toHaveBeenCalledWith('a1', 'user', 'u3', 'view')
})

it('adds someone who has no account yet, and says so when that fails', async () => {
  await screen.findByText('Ben')
  const add = async () => {
    fireEvent.change(screen.getByLabelText('Add a person'), { target: { value: 'dee' } })
    fireEvent.click(await screen.findByLabelText('Add Dee'))
  }
  api.accountIdOf.mockRejectedValueOnce(new Error('offline'))
  await add()
  await screen.findByText(/Dee could not be added/)
  expect(api.setArtifactGrant).not.toHaveBeenCalled()
  await add()
  await waitFor(() =>
    expect(api.setArtifactGrant).toHaveBeenCalledWith('a1', 'user', 'new', 'view')
  )
})

it('removes a person', async () => {
  fireEvent.click(await screen.findByLabelText('Remove Ben'))
  await waitFor(() => expect(onChanged).toHaveBeenCalled())
  expect(api.removeArtifactGrant).toHaveBeenCalledWith('a1', 'user', 'u2')
})

it('transfers only after a confirmation, then closes', async () => {
  fireEvent.change(screen.getByLabelText('Transfer ownership'), { target: { value: 'ben' } })
  fireEvent.click(await screen.findByLabelText('Make owner ben@example.com'))
  expect(api.transferArtifact).not.toHaveBeenCalled()
  await screen.findByText(/Ann keeps edit access/)
  fireEvent.click(screen.getByRole('button', { name: 'Transfer' }))
  await waitFor(() => expect(onClose).toHaveBeenCalled())
  expect(api.transferArtifact).toHaveBeenCalledWith('a1', 'u2')
})

it('shows why a change failed', async () => {
  api.patchArtifact.mockRejectedValue(new Error('offline'))
  fireEvent.click(screen.getByLabelText('Everyone in the organization can view'))
  expect((await screen.findByRole('alert')).textContent).toContain('Share failed')
})

it('offers the data settings only for a page that has data, and asks before clearing', async () => {
  const setting = 'Everyone who can view can also change its data'
  expect(screen.queryByLabelText(setting)).toBeNull()
  cleanup()
  show({ ...artifact, data: { open: false, any: true } })
  fireEvent.click(screen.getByLabelText(setting))
  await waitFor(() => expect(api.setArtifactDataAccess).toHaveBeenCalledWith('a1', true))
  await waitFor(() => expect(screen.getByLabelText(setting)).toBeEnabled())
  fireEvent.click(screen.getByRole('button', { name: 'Clear all data…' }))
  expect(api.clearArtifactData).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Clear' }))
  await waitFor(() => expect(api.clearArtifactData).toHaveBeenCalledWith('a1'))
})

it('offers a public link only where the deployment has them, and asks first', async () => {
  expect(screen.queryByText(/public link/i)).toBeNull()
  cleanup()
  show({ ...artifact, title: 'T', currentRevId: 'r2', publicAccess: { link: null } })
  fireEvent.click(screen.getByRole('button', { name: 'Create public link…' }))
  expect(api.setArtifactPublicLink).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Make public' }))
  // The version on screen, not whatever is newest on the server.
  await waitFor(() => expect(api.setArtifactPublicLink).toHaveBeenCalledWith('a1', 'r2'))
})

it('says when the public page is behind, and removes the link only when confirmed', async () => {
  const link = { url: 'https://pages.test/p', title: 'T', revisionId: 'r2', revisionCreatedAt: 1 }
  const shared = { ...artifact, title: 'T', currentRevId: 'r2', isPublic: true }
  cleanup()
  show({ ...shared, publicAccess: { link } })
  screen.getByText(link.url)
  const update = 'Make current version public'
  expect(screen.queryByRole('button', { name: update })).toBeNull()
  cleanup()
  show({ ...shared, currentRevId: 'r3', publicAccess: { link } })
  fireEvent.click(screen.getByRole('button', { name: update }))
  await waitFor(() => expect(api.setArtifactPublicLink).toHaveBeenCalledWith('a1', 'r3'))
  await waitFor(() => expect(screen.getByRole('button', { name: update })).toBeEnabled())
  fireEvent.click(screen.getByRole('button', { name: 'Remove public link…' }))
  expect(api.removeArtifactPublicLink).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Remove link' }))
  await waitFor(() => expect(api.removeArtifactPublicLink).toHaveBeenCalledWith('a1'))
})
