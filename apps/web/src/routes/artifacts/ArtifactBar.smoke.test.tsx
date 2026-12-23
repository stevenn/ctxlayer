import { MantineProvider } from '@mantine/core'
import type { ArtifactDetail, ArtifactLevel } from '@ctxlayer/shared'
import { fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { expect, it, vi } from 'vitest'

vi.mock('../../lib/api', () => ({
  fetchArtifactVersions: vi.fn().mockResolvedValue([]),
  fetchInbox: vi.fn().mockResolvedValue({ unread: 0, items: [], email: null, emailTo: null })
}))

import { ArtifactBar } from './ArtifactBar'

const act = {
  onComments: vi.fn(),
  onPreview: vi.fn(),
  onRestore: vi.fn(),
  onShare: vi.fn(),
  onDelete: vi.fn()
}
function show(level: ArtifactLevel, previewRev: string | null = null, savesData = false) {
  const artifact = {
    id: 'a1',
    title: 'Report',
    visibility: 'org',
    level,
    currentRevId: 'r2',
    updatedAt: 1,
    createdBy: { id: 'u1', email: 'ann@example.com', name: 'Ann' },
    publishedBy: { id: 'u2', email: 'ben@example.com', name: 'Ben' },
    comments: level === 'view' ? null : { open: 3, new: 2 }
  } as ArtifactDetail
  render(
    <MantineProvider env="test">
      <MemoryRouter>
        <ArtifactBar
          artifact={artifact}
          previewRev={previewRev}
          busy={false}
          commentsOpen={false}
          mentioned={false}
          savesData={savesData}
          {...act}
        />
      </MemoryRouter>
    </MantineProvider>
  )
}

it('names ctxlayer, and gives a viewer details only', async () => {
  show('view')
  expect(screen.getByRole('link', { name: 'ctxlayer: all artifacts' })).toHaveTextContent(
    'ctxlayer'
  )
  expect(screen.queryByRole('button', { name: /^Comments/ })).toBeNull()
  expect(screen.queryByRole('button', { name: /^Share/ })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Page details and options' }))
  const text = (await screen.findByText(/^Hosted on ctxlayer/)).textContent
  expect(text).toContain('Owned by Ann')
  expect(text).toContain('published by Ben')
  expect(screen.queryAllByRole('menuitem')).toEqual([])
})

it('gives a commenter the comments but not sharing', () => {
  show('comment')
  fireEvent.click(screen.getByRole('button', { name: 'Comments, 2 new' }))
  expect(act.onComments).toHaveBeenCalled()
  expect(screen.queryByRole('button', { name: /^Share/ })).toBeNull()
})

it('lets the owner share, delete, and leave or restore an earlier version', async () => {
  show('owner', 'r1')
  fireEvent.click(screen.getByRole('button', { name: 'Shared: change sharing' }))
  expect(act.onShare).toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Back to current' }))
  expect(act.onPreview).toHaveBeenCalledWith(null)
  fireEvent.click(screen.getByRole('button', { name: 'Restore' }))
  expect(act.onRestore).toHaveBeenCalledWith('r1')
  fireEvent.click(screen.getByRole('button', { name: 'Page details and options' }))
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete…' }))
  expect(act.onDelete).toHaveBeenCalled()
})

it('says that a page saves data, to those who may change it', async () => {
  show('comment', null, true)
  screen.getByText('Saves with your name')
  fireEvent.click(screen.getByRole('button', { name: 'Page details and options' }))
  await screen.findByText(/What you change on this page is saved with your name/)
})
