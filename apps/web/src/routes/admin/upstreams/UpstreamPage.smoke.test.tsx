import { fireEvent, render, screen } from '@testing-library/react'
import { MantineProvider } from '@mantine/core'
import { RouterProvider, createMemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DialogProvider } from '../../../lib/dialogs'

// An upstream has a page of its own, with its tasks on tabs that have an
// address — so the return from a sign-in can land on the right one.

const { row } = vi.hoisted(() => ({
  row: {
    id: 'u1',
    slug: 'up-github',
    displayName: 'GitHub',
    transport: 'streamable_http' as const,
    url: 'https://mcp.example.com/mcp',
    authStrategy: 'user_oauth' as const,
    authConfig: {
      oauth: {
        clientId: 'abc',
        authorizeUrl: 'https://login.example.com/authorize',
        tokenUrl: 'https://login.example.com/token'
      }
    },
    enabled: true,
    visibility: [],
    toolsCount: 0,
    toolsCachedAt: null,
    currentUserConnected: false,
    sharedCredentialConfigured: false,
    clientSecretConfigured: true,
    observedGrantDays: null,
    private: false,
    oauthRedirectUri: 'https://ctx.test/api/upstreams/oauth/callback',
    createdAt: 1_700_000_000,
    updatedAt: 1_700_000_500
  }
}))

vi.mock('../../../lib/api', () => ({
  fetchAdminUpstream: vi.fn().mockResolvedValue(row),
  fetchAdminUpstreamTools: vi
    .fn()
    .mockResolvedValue({ tools: [], attachedSkills: [], attachedDocs: [] }),
  fetchTeams: vi.fn().mockResolvedValue([]),
  fetchProducts: vi.fn().mockResolvedValue([]),
  fetchRoles: vi.fn().mockResolvedValue([]),
  adminPatchUpstream: vi.fn().mockResolvedValue(row),
  adminListToolAccess: vi.fn().mockResolvedValue({ rules: [] }),
  fetchAdminUpstreamToolAccess: vi.fn().mockResolvedValue({ rules: [] })
}))

import { fetchAdminUpstreamTools } from '../../../lib/api'
import { UpstreamPage } from './UpstreamPage'

function open(search = '') {
  const router = createMemoryRouter(
    [{ path: '/app/admin/upstreams/:id', element: <UpstreamPage /> }],
    { initialEntries: [`/app/admin/upstreams/u1${search}`] }
  )
  render(
    <MantineProvider>
      <DialogProvider>
        <RouterProvider router={router} />
      </DialogProvider>
    </MantineProvider>
  )
  return router
}

describe('UpstreamPage (render smoke)', () => {
  beforeEach(() => vi.clearAllMocks())

  it('shows the upstream with what is left to do', async () => {
    open()
    expect(await screen.findByRole('heading', { name: 'GitHub' })).toBeInTheDocument()
    for (const tab of ['Overview', 'Setup', 'Access', 'Tools (0)', 'Advanced']) {
      expect(screen.getByRole('tab', { name: tab })).toBeInTheDocument()
    }
    expect(screen.getByText(/Connect your own account below/)).toBeInTheDocument()
    expect(screen.getByText(/Nobody can use it yet/)).toBeInTheDocument()
  })

  it('opens on the tab in the address and keeps the address in step', async () => {
    const router = open('?tab=setup')
    await screen.findByRole('heading', { name: 'GitHub' })
    expect(screen.getByRole('tab', { name: 'Setup' })).toHaveAttribute('aria-selected', 'true')
    // The redirect URL to allow at the provider is there to copy.
    expect(screen.getByText('https://ctx.test/api/upstreams/oauth/callback')).toBeVisible()

    fireEvent.click(screen.getByRole('tab', { name: 'Advanced' }))
    expect(router.state.location.search).toBe('?tab=advanced')
  })

  it('says so when the sign-in round-trip comes back', async () => {
    open('?oauth_connected=up-github')
    await screen.findByRole('heading', { name: 'GitHub' })
    expect(screen.getByRole('alert')).toBeInTheDocument()
  })

  it('warns before a save that signs everyone out', async () => {
    open('?tab=setup')
    await screen.findByRole('heading', { name: 'GitHub' })
    expect(screen.queryByText(/signs every user out/)).toBeNull()
    fireEvent.change(screen.getByLabelText('Server address'), {
      target: { value: 'https://other.example.com/mcp' }
    })
    expect(screen.getByText(/signs every user out/)).toBeInTheDocument()
    expect(screen.getByText('Unsaved changes')).toBeInTheDocument()
  })

  it('finds a tool by its own or its agent-visible name', async () => {
    const tool = (toolName: string) => ({
      toolName,
      description: `What ${toolName} does.`,
      inputSchema: {},
      cachedAt: 1_700_000_000,
      attachedSkills: [],
      attachedDocs: []
    })
    vi.mocked(fetchAdminUpstreamTools).mockResolvedValueOnce({
      upstreamId: 'u1',
      slug: 'up-github',
      tools: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'get_me'].map(tool),
      attachedSkills: [],
      attachedDocs: []
    })
    open('?tab=tools')
    const search = await screen.findByLabelText('Search tools')
    fireEvent.change(search, { target: { value: 'up-github__get_me' } })
    expect(screen.getByText('get_me')).toBeVisible()
    expect(screen.getByText('up-github__get_me')).toBeVisible()
    expect(screen.queryByText('What a does.')).toBeNull()
  })
})
