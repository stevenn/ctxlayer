import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MantineProvider } from '@mantine/core'
import { RouterProvider, createMemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AdminGitConnectionRow } from '@ctxlayer/shared'
import { DialogProvider } from '../../../lib/dialogs'

// A connection has a page of its own: how its repositories sign in is set
// once here, and the repositories are listed under it.

const { api, row } = vi.hoisted(() => {
  const row = {
    id: 'conn1',
    slug: 'conn-acme',
    displayName: 'Acme GitHub',
    provider: 'github' as const,
    baseUrl: null,
    readStrategy: 'shared_bearer' as const,
    writeStrategy: 'user_bearer' as const,
    visibility: [],
    sharedCredentialConfigured: false,
    oauth: null,
    clientSecretConfigured: false,
    oauthRedirectUri: 'https://ctx.test/api/git-sources/oauth/callback',
    currentUserConnected: false,
    repos: [
      {
        id: 'gs1',
        slug: 'repo-docs',
        displayName: 'Docs',
        owner: 'acme',
        project: '',
        repo: 'docs',
        enabled: true,
        lastSyncedAt: null,
        lastSyncStatus: null,
        syncAsUser: null
      },
      {
        id: 'gs2',
        slug: 'repo-handbook',
        displayName: 'Handbook',
        owner: 'acme',
        project: '',
        repo: 'handbook',
        enabled: true,
        lastSyncedAt: 1_700_000_000,
        lastSyncStatus: 'ok' as const,
        syncAsUser: null
      }
    ],
    discovery: {
      orgScope: '',
      enabled: false,
      lastRunAt: null,
      lastError: null,
      newRepos: [] as AdminGitConnectionRow['discovery']['newRepos']
    },
    createdAt: 1,
    updatedAt: 1
  }
  return {
    row,
    api: {
      fetchAdminGitConnection: vi.fn(),
      adminPutGitSharedCredential: vi.fn(),
      adminDiscoverGitRepos: vi.fn(),
      adminAddGitRepos: vi.fn(),
      adminAcknowledgeGitRepos: vi.fn(),
      adminPatchGitConnection: vi.fn(),
      adminDeleteGitConnection: vi.fn()
    }
  }
})
vi.mock('../../../lib/api', () => ({
  ...api,
  fetchTeams: vi.fn().mockResolvedValue([]),
  fetchProducts: vi.fn().mockResolvedValue([])
}))

import { ConnectionPage, nextSteps } from './ConnectionPage'

const listed = (repo: string, added: boolean) => ({
  owner: 'acme',
  project: '',
  repo,
  defaultBranch: 'main',
  private: true,
  archived: false,
  added
})

function open(search = '') {
  const router = createMemoryRouter(
    [
      { path: '/app/admin/git-connections/:id', element: <ConnectionPage /> },
      { path: '/app/admin/git-sources', element: <p>the list</p> }
    ],
    { initialEntries: [`/app/admin/git-connections/conn1${search}`] }
  )
  render(
    <MantineProvider>
      <DialogProvider>
        <RouterProvider router={router} />
      </DialogProvider>
    </MantineProvider>
  )
}

describe('ConnectionPage', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    api.fetchAdminGitConnection.mockResolvedValue({ ...row })
    api.adminPutGitSharedCredential.mockResolvedValue(undefined)
    api.adminPatchGitConnection.mockResolvedValue(undefined)
  })

  it('lists the repositories under the connection, each linking to its page', async () => {
    open()
    expect(await screen.findByRole('heading', { name: 'Acme GitHub' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Docs' })).toHaveAttribute(
      'href',
      '/app/admin/git-sources/gs1'
    )
    expect(screen.getByRole('link', { name: 'Handbook' })).toBeInTheDocument()
    expect(screen.getByText(/Set the shared token on the Sign-in tab/)).toBeInTheDocument()
  })

  it('sets the shared token on the connection', async () => {
    open('?tab=sign-in')
    await screen.findByRole('heading', { name: 'Acme GitHub' })
    fireEvent.change(screen.getByLabelText(/Shared token/), { target: { value: 'a-token' } })
    fireEvent.click(screen.getByRole('button', { name: 'Set token' }))
    await waitFor(() =>
      expect(api.adminPutGitSharedCredential).toHaveBeenCalledWith('conn1', { token: 'a-token' })
    )
    expect(await screen.findByText(/Its repositories are syncing now/)).toBeInTheDocument()
  })

  it('tests the connection and says what it found', async () => {
    api.adminDiscoverGitRepos.mockResolvedValue({
      ok: true,
      via: 'shared',
      account: 'docs-bot',
      complete: true,
      repos: [listed('handbook', true), listed('adr', false)]
    })
    open()
    await screen.findByRole('heading', { name: 'Acme GitHub' })
    fireEvent.click(screen.getByRole('button', { name: 'Test connection' }))
    expect(
      await screen.findByText(
        'It works, signed in as docs-bot: 2 repositories within reach. Checked with the shared token.'
      )
    ).toBeInTheDocument()
  })

  it('says why a test failed without sending the admin elsewhere', async () => {
    api.adminDiscoverGitRepos.mockResolvedValue({ ok: false, reason: 'no_credential' })
    open()
    await screen.findByRole('heading', { name: 'Acme GitHub' })
    fireEvent.click(screen.getByRole('button', { name: 'Test connection' }))
    expect(await screen.findByText(/No shared token is set yet/)).toBeInTheDocument()
  })

  it('picks repositories from the provider’s list and adds them', async () => {
    api.adminDiscoverGitRepos.mockResolvedValue({
      ok: true,
      via: 'shared',
      account: null,
      complete: true,
      repos: [listed('handbook', true), listed('adr', false), listed('runbooks', false)]
    })
    api.adminAddGitRepos.mockResolvedValue({
      added: [{ id: 'gs9', slug: 'repo-adr', repo: 'adr' }],
      skipped: []
    })
    open()
    await screen.findByRole('heading', { name: 'Acme GitHub' })
    fireEvent.click(screen.getByRole('button', { name: '+ Pick from a list' }))
    // What is mirrored already is shown ticked and cannot be picked again.
    expect(await screen.findByRole('checkbox', { name: /acme\/handbook/ })).toBeDisabled()
    fireEvent.change(screen.getByLabelText('Filter repositories'), { target: { value: 'adr' } })
    expect(screen.queryByRole('checkbox', { name: /acme\/runbooks/ })).toBeNull()
    fireEvent.click(screen.getByRole('checkbox', { name: /acme\/adr/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Add repository' }))
    await waitFor(() =>
      expect(api.adminAddGitRepos).toHaveBeenCalledWith('conn1', {
        repos: [{ owner: 'acme', project: '', repo: 'adr' }]
      })
    )
    expect(await screen.findByText(/1 repository added\. They are syncing now/)).toBeInTheDocument()
  })

  it('offers repositories the hourly check found, to add or dismiss', async () => {
    const found = { owner: 'acme', project: '', repo: 'adr', defaultBranch: 'main', firstSeenAt: 1_700_000_000 }
    api.fetchAdminGitConnection.mockResolvedValue({
      ...row,
      sharedCredentialConfigured: true,
      discovery: { ...row.discovery, orgScope: 'acme', enabled: true, newRepos: [found] }
    })
    api.adminAcknowledgeGitRepos.mockResolvedValue(undefined)
    open()
    expect(await screen.findByText('1 new repository found')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
    await waitFor(() =>
      expect(api.adminAcknowledgeGitRepos).toHaveBeenCalledWith('conn1', { repos: [found] })
    )
  })

  it('keeps the hourly check off until there is an account to stay inside', async () => {
    open()
    await screen.findByRole('heading', { name: 'Acme GitHub' })
    const watch = screen.getByRole('switch', { name: /Look for new repositories every hour/ })
    expect(watch).toBeDisabled()
    fireEvent.change(screen.getByLabelText(/Owner or organization/), { target: { value: 'acme' } })
    expect(watch).toBeEnabled()
    fireEvent.click(watch)
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() =>
      expect(api.adminPatchGitConnection).toHaveBeenCalledWith('conn1', {
        orgScope: 'acme',
        discoverNewRepos: true
      })
    )
  })

  it('deletes the connection after saying what goes with it', async () => {
    api.adminDeleteGitConnection.mockResolvedValue(undefined)
    open()
    fireEvent.click(await screen.findByRole('button', { name: 'Delete this connection…' }))
    expect(await screen.findByText(/and its 2 repositories\?/)).toBeInTheDocument()
    expect(api.adminDeleteGitConnection).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
    await waitFor(() => expect(api.adminDeleteGitConnection).toHaveBeenCalledWith('conn1'))
    expect(await screen.findByText('the list')).toBeInTheDocument()
  })

  it('a connection without repositories says so, and waits for one before listing personally', async () => {
    api.fetchAdminGitConnection.mockResolvedValue({ ...row, repos: [], readStrategy: 'user_oauth' })
    open()
    expect(await screen.findByText('No repositories yet.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Test connection' })).toBeDisabled()
    expect(screen.getByRole('button', { name: '+ Pick from a list' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Add by address' })).toBeEnabled()
  })

  it('opens on the tab in the address', async () => {
    open('?tab=sign-in')
    await screen.findByRole('heading', { name: 'Acme GitHub' })
    expect(screen.getByRole('tab', { name: 'Sign-in' })).toHaveAttribute('aria-selected', 'true')
  })
})

describe('nextSteps (connection)', () => {
  const conn = (over: Partial<AdminGitConnectionRow>): AdminGitConnectionRow => ({ ...row, ...over })

  it('asks for a sign-in app when people sign in at the provider', () => {
    expect(nextSteps(conn({ readStrategy: 'user_oauth' }))[0]).toMatch(/sign-in app/)
  })
  it('points at repositories whose scheduled check has nobody to run as', () => {
    const steps = nextSteps(
      conn({
        readStrategy: 'user_bearer',
        writeStrategy: 'user_bearer'
      })
    )
    expect(steps).toHaveLength(1)
    expect(steps[0]).toMatch(/no scheduled check/)
  })
  it('starts an empty connection off with adding a repository', () => {
    expect(nextSteps(conn({ repos: [], sharedCredentialConfigured: true }))).toEqual([
      expect.stringMatching(/^Add a repository/)
    ])
    expect(nextSteps(conn({ repos: [], readStrategy: 'user_bearer' }))[0]).toMatch(/by address/)
  })
  it('has nothing to say once the token is set', () => {
    expect(nextSteps(conn({ sharedCredentialConfigured: true }))).toEqual([])
  })
})
