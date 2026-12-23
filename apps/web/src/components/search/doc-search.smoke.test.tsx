// @vitest-environment jsdom
import { MantineProvider } from '@mantine/core'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { afterEach, beforeAll, expect, it, vi } from 'vitest'
import { SearchPanel } from './doc-search'

const section = { chunkIdx: 0, headings: ['H'], anchor: 'h', snippet: 'numbers', score: 0.9 }

vi.mock('../../lib/api', () => ({
  searchDocs: vi.fn(async () => ({
    results: [
      { docId: 'd1', slug: 'doc-one', title: 'A doc', topScore: 0.9, sections: [section] },
      {
        docId: 'a1',
        kind: 'artifact',
        slug: 'artifact-one',
        title: 'A page',
        topScore: 0.8,
        sections: [section]
      }
    ],
    interpretation: { rewrittenQuery: 'numbers', llmUsed: false }
  }))
}))

beforeAll(() => {
  window.matchMedia ??= (() => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {}
  })) as unknown as typeof window.matchMedia
})
afterEach(cleanup)

const Where = () => <output>{useLocation().pathname}</output>

it('opens an artifact at its permanent address and a doc in the library', async () => {
  render(
    <MantineProvider>
      <MemoryRouter>
        <SearchPanel />
        <Where />
      </MemoryRouter>
    </MantineProvider>
  )
  const input = screen.getByLabelText('Search docs and artifacts')
  fireEvent.change(input, { target: { value: 'numbers' } })
  fireEvent.submit(input)

  fireEvent.click(await screen.findByRole('button', { name: 'A page' }))
  expect(screen.getByRole('status').textContent).toBe('/a/a1')
  // Artifacts have no sections to jump to; only the doc offers that.
  expect(screen.getAllByText(/Open at this section/)).toHaveLength(1)
  expect(screen.getAllByText('Artifact')).toHaveLength(1)

  fireEvent.click(screen.getByRole('button', { name: 'A doc' }))
  expect(screen.getByRole('status').textContent).toBe('/app/docs/d1')
})
