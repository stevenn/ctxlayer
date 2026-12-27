import { MantineProvider } from '@mantine/core'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({
  accountIdOf: vi.fn(),
  adminDeleteArtifact: vi.fn(),
  adminFetchArtifacts: vi.fn(),
  adminRemovePublicLink: vi.fn(),
  adminTransferArtifact: vi.fn(),
  fetchPeople: vi.fn()
}))
vi.mock('../../lib/api', () => api)
const confirm = vi.hoisted(() => vi.fn())
vi.mock('../../lib/dialogs', () => ({ useDialogs: () => ({ confirm }) }))

import { resetPeople } from '../../lib/use-people-search'
import { AdminArtifacts } from './artifacts'

const ann = { id: 'u1', email: 'ann@example.com', name: 'Ann' }

beforeEach(() => {
  vi.clearAllMocks()
  resetPeople()
  api.adminFetchArtifacts.mockResolvedValue([
    { id: 'a1', title: 'Plans', updatedAt: 1, owner: ann },
    { id: 'a2', title: 'Left behind', updatedAt: 1, owner: null }
  ])
  api.fetchPeople.mockResolvedValue([ann, { id: 'u2', email: 'ben@example.com', name: 'Ben' }])
  api.accountIdOf.mockImplementation(async (p: { id: string }) => p.id)
  api.adminTransferArtifact.mockResolvedValue(undefined)
  api.adminDeleteArtifact.mockResolvedValue(undefined)
  render(
    <MantineProvider>
      <AdminArtifacts />
    </MantineProvider>
  )
})

it('lists pages by title and owner, without a link to open them', async () => {
  await screen.findByText('Plans')
  screen.getByText('No owner')
  expect(screen.queryByRole('link')).toBeNull()
  fireEvent.change(screen.getByLabelText('Search artifacts'), { target: { value: 'ann' } })
  expect(screen.queryByText('Left behind')).toBeNull()
})

it('transfers to a picked person after a confirmation', async () => {
  fireEvent.click(await screen.findByLabelText('Transfer Left behind'))
  fireEvent.change(await screen.findByLabelText('New owner'), { target: { value: 'b' } })
  fireEvent.click(await screen.findByLabelText('Choose Ben'))
  await screen.findByText(/Make Ben the owner/)
  expect(api.adminTransferArtifact).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Transfer' }))
  await waitFor(() => expect(api.adminTransferArtifact).toHaveBeenCalledWith('a2', 'u2'))
})

it('deletes only when that is confirmed', async () => {
  confirm.mockResolvedValueOnce(false)
  fireEvent.click(await screen.findByLabelText('Delete Plans'))
  await waitFor(() => expect(confirm).toHaveBeenCalled())
  expect(api.adminDeleteArtifact).not.toHaveBeenCalled()
  confirm.mockResolvedValueOnce(true)
  fireEvent.click(screen.getByLabelText('Delete Plans'))
  await waitFor(() => expect(api.adminDeleteArtifact).toHaveBeenCalledWith('a1'))
})

it('shows a public page and removes its link when that is confirmed', async () => {
  cleanup()
  const publicLink = {
    url: 'https://pages.test/p',
    title: 'P',
    revisionId: 'r',
    revisionCreatedAt: 1
  }
  api.adminFetchArtifacts.mockResolvedValue([
    { id: 'a1', title: 'Plans', updatedAt: 1, owner: ann, publicLink }
  ])
  render(
    <MantineProvider>
      <AdminArtifacts />
    </MantineProvider>
  )
  expect(await screen.findByRole('link', { name: 'Public page of Plans' })).toHaveAttribute(
    'href',
    publicLink.url
  )
  confirm.mockResolvedValueOnce(true)
  fireEvent.click(screen.getByLabelText('Remove public link of Plans'))
  await waitFor(() => expect(api.adminRemovePublicLink).toHaveBeenCalledWith('a1'))
})
