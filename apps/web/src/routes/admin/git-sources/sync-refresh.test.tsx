import { act, fireEvent, render, screen } from '@testing-library/react'
import { MantineProvider } from '@mantine/core'
import { RouterProvider, createMemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AdminGitSourceRow } from '@ctxlayer/shared'
import { DialogProvider } from '../../../lib/dialogs'

// A sync runs in the background. The repo's page follows it, so an old error
// never looks like the outcome of the sync that was just started.

const { api, server } = vi.hoisted(() => ({
  server: { row: {} as Record<string, unknown> },
  api: {
    adminPutGitSharedCredential: vi.fn(),
    adminSyncGitSource: vi.fn(),
    fetchAdminGitSource: vi.fn()
  }
}))
vi.mock('../../../lib/api', () => ({
  ...api,
  fetchTeams: vi.fn().mockResolvedValue([]),
  fetchProducts: vi.fn().mockResolvedValue([])
}))

import { GitSourcePage } from './GitSourcePage'

const FAILED: AdminGitSourceRow = {
  id: 'gs1',
  connectionId: 'c1',
  slug: 'repo-docs',
  displayName: 'docs',
  provider: 'github',
  baseUrl: null,
  owner: 'acme',
  project: '',
  repo: 'docs',
  branch: 'main',
  pathPrefix: '',
  folderRoot: '',
  productId: null,
  readStrategy: 'shared_bearer',
  writeStrategy: 'user_bearer',
  syncInterval: 'daily',
  enabled: true,
  lastSyncedAt: 100,
  lastSyncStatus: 'error',
  lastSyncError: 'no_read_token',
  sharedCredentialConfigured: false,
  currentUserConnected: false,
  syncAsUser: null,
  oauth: null,
  clientSecretConfigured: false,
  oauthRedirectUri: 'https://ctx.test/api/git-sources/oauth/callback',
  visibility: [],
  docCount: 0,
  createdAt: 1,
  updatedAt: 1
}
const SYNCED = { lastSyncedAt: 200, lastSyncStatus: 'ok', lastSyncError: null, docCount: 82 }
const ERROR = /No credential connected/

const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))
async function open() {
  const router = createMemoryRouter(
    [{ path: '/app/admin/git-sources/:id', element: <GitSourcePage /> }],
    { initialEntries: ['/app/admin/git-sources/gs1'] }
  )
  render(
    <MantineProvider>
      <DialogProvider>
        <RouterProvider router={router} />
      </DialogProvider>
    </MantineProvider>
  )
  await wait(500)
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  server.row = { ...FAILED }
  api.fetchAdminGitSource.mockImplementation(async () => ({ ...server.row }))
  api.adminSyncGitSource.mockResolvedValue(undefined)
  api.adminPutGitSharedCredential.mockImplementation(async () => {
    server.row.sharedCredentialConfigured = true
  })
})
afterEach(() => vi.useRealTimers())

it('replaces the old error once the sync started by a new token has finished', async () => {
  await open()
  expect(screen.getByText(ERROR)).toBeTruthy()
  // The token lives on the Credentials tab; its panel is mounted but hidden.
  fireEvent.change(screen.getByLabelText(/Shared token/), { target: { value: 'a-token' } })
  fireEvent.click(screen.getByRole('button', { name: 'Set token', hidden: true }))
  await wait(4_000)
  expect(screen.getByText('Syncing…')).toBeTruthy()
  expect(screen.queryByText(ERROR)).toBeNull()

  Object.assign(server.row, SYNCED)
  await wait(3_000)
  expect(screen.queryByText('Syncing…')).toBeNull()
  expect(screen.getByText(/· ok$/)).toBeTruthy()

  const calls = api.fetchAdminGitSource.mock.calls.length
  await wait(30_000)
  expect(api.fetchAdminGitSource).toHaveBeenCalledTimes(calls)
})

it('does not take an earlier sync for the one just started', async () => {
  await open()
  Object.assign(server.row, SYNCED)
  fireEvent.click(screen.getByRole('button', { name: 'Sync now' }))
  await wait(7_000)
  expect(screen.getByText('Syncing…')).toBeTruthy()
  Object.assign(server.row, { lastSyncedAt: 300, lastSyncStatus: 'partial' })
  await wait(3_000)
  expect(screen.getByText(/· partial$/)).toBeTruthy()
})

it('keeps asking after a failed request, and gives up in the end', async () => {
  await open()
  fireEvent.click(screen.getByRole('button', { name: 'Sync now' }))
  await wait(100)
  api.fetchAdminGitSource.mockRejectedValueOnce(new Error('offline'))
  await wait(10_000)
  expect(screen.getByText('Syncing…')).toBeTruthy()
  await wait(5 * 60_000)
  expect(screen.queryByText('Syncing…')).toBeNull()
  expect(screen.getByText(/No result from the sync yet/)).toBeTruthy()
})
