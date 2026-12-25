import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { MantineProvider } from '@mantine/core'

vi.mock('../../lib/api', () => ({
  fetchDocs: vi.fn().mockResolvedValue([]),
  fetchDocGitSource: vi.fn().mockResolvedValue({
    markdown: '---\nname: lab-page\ntools: [search]\n---\n\n# Lab page\n\nBody text.\n'
  })
}))
// Only the blocks matter here, not how the editor draws them.
vi.mock('../../components/editor/blocknote-editor', () => ({
  BlockNoteEditor: ({ initialBlocks }: { initialBlocks: unknown[] }) => (
    <pre data-testid="blocks">{JSON.stringify(initialBlocks)}</pre>
  )
}))

import { DocPreviewBody } from './DocPreviewBody'

describe('DocPreviewBody', () => {
  it('leaves frontmatter out of a git doc that has no snapshot yet', async () => {
    render(
      <MantineProvider>
        <DocPreviewBody docId="d_1" blocks={[]} isGit />
      </MantineProvider>
    )
    const blocks = JSON.parse((await screen.findByTestId('blocks')).textContent ?? '[]')
    expect(blocks[0].type).toBe('heading')
    expect(JSON.stringify(blocks)).toContain('Body text.')
    expect(JSON.stringify(blocks)).not.toContain('lab-page')
  })
})
