import { MantineProvider } from '@mantine/core'
import type { ArtifactSummary } from '@ctxlayer/shared'
import { fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { expect, it, vi } from 'vitest'

const { items } = vi.hoisted(() => {
  const page = (
    title: string,
    author: string,
    visibility: 'private' | 'org',
    grantCount = 0
  ): ArtifactSummary => ({
    id: title,
    slug: title,
    title,
    description: 'd',
    visibility,
    tags: { teams: [], products: [], tags: [] },
    createdAt: 0,
    updatedAt: 0,
    createdBy: { id: author, email: `${author}@example.com`, name: author },
    level: author === 'u1' ? 'owner' : 'view',
    grantCount: author === 'u1' ? grantCount : null,
    canWrite: author === 'u1'
  })
  return {
    items: [
      page('My draft', 'u1', 'private'),
      page('My report', 'u1', 'org'),
      page('My shared draft', 'u1', 'private', 2),
      page('Their draft', 'u2', 'private')
    ]
  }
})

vi.mock('../../lib/api', () => ({
  fetchArtifactMentions: vi.fn().mockResolvedValue([
    {
      artifactId: 'a9',
      title: 'Plans',
      threadId: 't9',
      author: { id: 'u2', email: 'ben@example.com', name: 'Ben' },
      createdAt: 1
    }
  ]),
  fetchArtifacts: vi.fn().mockResolvedValue(items),
  fetchMe: vi.fn().mockResolvedValue({ id: 'u1', role: 'admin' }),
  fetchTeams: vi.fn().mockResolvedValue([]),
  fetchProducts: vi.fn().mockResolvedValue([])
}))

import { ArtifactsHome } from './index'

it('"My private" leaves only the caller\'s own private pages', async () => {
  render(
    <MantineProvider>
      <MemoryRouter>
        <ArtifactsHome />
      </MemoryRouter>
    </MantineProvider>
  )
  await screen.findByText('Their draft')
  // Where the reader is mentioned, with a link to that thread.
  expect((await screen.findByText('Plans')).getAttribute('href')).toBe('/a/a9?thread=t9')
  fireEvent.click(screen.getByLabelText('My private'))
  expect(screen.getByText('My draft')).toBeInTheDocument()
  expect(screen.queryByText('My report')).toBeNull()
  expect(screen.queryByText('My shared draft')).toBeNull()
  expect(screen.queryByText('Their draft')).toBeNull()
  fireEvent.click(screen.getByLabelText('My private'))
  expect(screen.getByText('Their draft')).toBeInTheDocument()
})
