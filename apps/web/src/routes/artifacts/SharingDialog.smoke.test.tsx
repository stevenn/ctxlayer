import { MantineProvider } from '@mantine/core'
import type { ArtifactDetail } from '@ctxlayer/shared'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({
  fetchArtifactGrants: vi.fn(),
  fetchTeams: vi.fn(),
  patchArtifact: vi.fn(),
  removeArtifactGrant: vi.fn(),
  searchUsers: vi.fn(),
  setArtifactGrant: vi.fn(),
  transferArtifact: vi.fn()
}))
vi.mock('../../lib/api', () => api)

import { SharingDialog } from './SharingDialog'

const artifact = {
  id: 'a1',
  visibility: 'private',
  level: 'owner',
  createdBy: { id: 'u1', email: 'ann@example.com', name: 'Ann' }
} as ArtifactDetail
const onChanged = vi.fn().mockResolvedValue(undefined)
const onClose = vi.fn()

beforeEach(() => {
  vi.clearAllMocks()
  api.fetchArtifactGrants.mockResolvedValue([
    { kind: 'user', id: 'u2', name: 'Ben', email: 'ben@example.com', level: 'view' }
  ])
  api.fetchTeams.mockResolvedValue([])
  api.searchUsers.mockResolvedValue([
    { id: 'u1', email: 'ann@example.com' },
    { id: 'u2', email: 'ben@example.com' },
    { id: 'u3', email: 'cas@example.com' }
  ])
  for (const f of ['patchArtifact', 'removeArtifactGrant', 'setArtifactGrant', 'transferArtifact'])
    api[f as 'patchArtifact'].mockResolvedValue(undefined)
  render(
    <MantineProvider>
      <SharingDialog artifact={artifact} onChanged={onChanged} onClose={onClose} />
    </MantineProvider>
  )
})

it('adds a person to view, offering only people without access', async () => {
  await screen.findByText('Ben')
  fireEvent.change(screen.getByLabelText('Add a person'), { target: { value: 'example' } })
  fireEvent.click(await screen.findByLabelText('Add cas@example.com'))
  expect(screen.queryByLabelText('Add ann@example.com')).toBeNull()
  expect(screen.queryByLabelText('Add ben@example.com')).toBeNull()
  await waitFor(() => expect(onChanged).toHaveBeenCalled())
  expect(api.setArtifactGrant).toHaveBeenCalledWith('a1', 'user', 'u3', 'view')
})

it('removes a person', async () => {
  fireEvent.click(await screen.findByLabelText('Remove Ben'))
  await waitFor(() => expect(onChanged).toHaveBeenCalled())
  expect(api.removeArtifactGrant).toHaveBeenCalledWith('a1', 'user', 'u2')
})

it('transfers only after a confirmation, then closes', async () => {
  fireEvent.change(screen.getByLabelText('Transfer ownership'), { target: { value: 'example' } })
  fireEvent.click(await screen.findByLabelText('Make owner ben@example.com'))
  expect(api.transferArtifact).not.toHaveBeenCalled()
  screen.getByText(/Ann keeps edit access/)
  fireEvent.click(screen.getByRole('button', { name: 'Transfer' }))
  await waitFor(() => expect(onClose).toHaveBeenCalled())
  expect(api.transferArtifact).toHaveBeenCalledWith('a1', 'u2')
})

it('shows why a change failed', async () => {
  api.patchArtifact.mockRejectedValue(new Error('offline'))
  fireEvent.click(screen.getByLabelText('Everyone in the organization can view'))
  expect((await screen.findByRole('alert')).textContent).toContain('Share failed')
})
