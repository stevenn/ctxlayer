import { describe, it, expect, vi, beforeEach } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { MantineProvider } from '@mantine/core'
import { RouterProvider, createMemoryRouter } from 'react-router-dom'
import type { DocSummary, MeResponse } from '@ctxlayer/shared'
import { DialogProvider } from '../../lib/dialogs'

// Render smoke-test for the post-split DocsList screen. We mock the api
// module at the exact specifier the component imports ('../../lib/api')
// so no network happens, then full-mount the screen and assert it reaches
// its post-fetch "ready" state without throwing. This catches prop-wiring
// regressions from the 1000+ LoC → folder split that typecheck can't.

// Fixtures live in vi.hoisted so they're initialised before the hoisted
// vi.mock factory below references them.
const { me, docs } = vi.hoisted(() => {
  const me: MeResponse = {
    id: 'u_1',
    email: 'op@example.com',
    name: 'Op',
    role: 'admin',
    idp: 'github'
  }
  const docs: DocSummary[] = [
    {
      id: 'd_1',
      title: 'Onboarding guide',
      slug: 'onboarding-guide',
      folder: null,
      gitSourceId: null,
      gitSourceSlug: null,
      gitSourceName: null,
      createdAt: 1_700_000_000,
      updatedAt: 1_700_000_500,
      createdBy: { id: 'u_1', email: 'op@example.com', name: 'Op' },
      updatedBy: { id: 'u_1', email: 'op@example.com', name: 'Op' },
      lockedAt: null,
      lockedBy: null
    }
  ]
  return { me, docs }
})

vi.mock('../../lib/api', () => ({
  fetchMe: vi.fn().mockResolvedValue(me),
  fetchDocs: vi.fn().mockResolvedValue(docs),
  // The preview pane stays on its loader.
  fetchDoc: vi.fn(() => new Promise(() => {})),
  fetchDocContent: vi.fn(() => new Promise(() => {})),
  adminReindexAllDocs: vi.fn().mockResolvedValue({ queued: 0, total: 0 }),
  renameFolder: vi.fn().mockResolvedValue({ moved: 0, ids: [] }),
  deleteFolder: vi.fn().mockResolvedValue(undefined),
  patchDoc: vi.fn().mockResolvedValue(undefined)
}))

import { DocsWorkspace } from './index'

function renderScreen() {
  const router = createMemoryRouter([
    { path: '/', element: <DocsWorkspace /> },
    { path: '/app/docs/:id', element: <DocsWorkspace /> }
  ])
  return render(
    <MantineProvider>
      <DialogProvider>
        <RouterProvider router={router} />
      </DialogProvider>
    </MantineProvider>
  )
}

describe('DocsWorkspace (render smoke)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
  })

  it('mounts and renders the library heading after the docs fetch resolves', async () => {
    renderScreen()
    expect(await screen.findByText('Context Library')).toBeInTheDocument()
    // The mocked doc lands in the tree once fetchDocs resolves.
    expect(await screen.findByText('Onboarding guide')).toBeInTheDocument()
  })

  it('lists docs inside the folder tree, every folder as a folder', async () => {
    const api = await import('../../lib/api')
    const base = docs[0]!
    const git = { ...base, gitSourceId: 'g_1', gitSourceSlug: 'repo', gitSourceName: 'repo' }
    vi.mocked(api.fetchDocs).mockResolvedValueOnce([
      { ...base, id: 'd_2', title: 'Spec', slug: 'doc-spec', folder: '/specs' },
      { ...git, id: 'd_3', title: 'MailJob', slug: 'doc-mailjob', folder: '/mail-job' },
      { ...git, id: 'd_4', title: 'One', slug: 'doc-one', folder: '/multi' },
      { ...git, id: 'd_5', title: 'Two', slug: 'doc-two', folder: '/multi' }
    ])
    renderScreen()
    // A folder with one doc is a folder like any other, closed at first.
    const folder = await screen.findByText('mail-job')
    expect(screen.queryByText('MailJob')).not.toBeInTheDocument()
    fireEvent.click(folder)
    expect(screen.getByText('MailJob')).toBeInTheDocument()
    expect(screen.queryByText('Two')).not.toBeInTheDocument()
    fireEvent.click(screen.getByText('multi'))
    expect(screen.getByText('Two')).toBeInTheDocument()
    // The filter opens whatever holds a match, and hides the rest.
    fireEvent.change(screen.getByLabelText('Quick filter docs'), { target: { value: 'spec' } })
    expect(screen.getByText('Spec')).toBeInTheDocument()
    expect(screen.queryByText('MailJob')).not.toBeInTheDocument()
  })

  it('renders the empty-state when no docs come back', async () => {
    const api = await import('../../lib/api')
    vi.mocked(api.fetchDocs).mockResolvedValueOnce([])
    renderScreen()
    expect(await screen.findByText(/No docs yet/)).toBeInTheDocument()
  })
})
