import { createRef } from 'react'
import { expect, it } from 'vitest'
import { act, render } from '@testing-library/react'
import { MantineProvider } from '@mantine/core'
import { MemoryRouter } from 'react-router-dom'
import { Awareness } from 'y-protocols/awareness'
import * as Y from 'yjs'
import { BlockNoteEditor, type BlockNoteEditorHandle } from './blocknote-editor'

// The collab room takes the first update of a git doc as its loaded text, and
// any later one as an edit. So loading has to be exactly one update.
it('loads text into an empty collab doc in one update', async () => {
  const doc = new Y.Doc()
  const fragment = doc.getXmlFragment('document-store')
  const ref = createRef<BlockNoteEditorHandle>()
  render(
    <MantineProvider>
      <MemoryRouter>
        <BlockNoteEditor
          ref={ref}
          initialBlocks={[]}
          editable
          collaboration={{
            provider: { awareness: new Awareness(doc) },
            fragment,
            user: { name: 'Op', color: '#000000' }
          }}
        />
      </MemoryRouter>
    </MantineProvider>
  )
  const wait = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 100)))
  await wait()
  expect(fragment.length).toBe(0)
  let updates = 0
  doc.on('update', () => updates++)
  act(() =>
    ref.current?.replaceBlocks([
      { type: 'heading', props: { level: 2 }, content: 'Title' },
      { type: 'numberedListItem', content: 'one', children: [{ type: 'paragraph', content: 'x' }] },
      { type: 'numberedListItem', content: 'two' },
      { type: 'codeBlock', props: { language: 'js' }, content: 'a()' },
      {
        type: 'table',
        content: { type: 'tableContent', rows: [{ cells: ['a', 'b'] }, { cells: ['c', 'd'] }] }
      }
    ])
  )
  await wait()
  expect(fragment.length).toBeGreaterThan(0)
  expect(updates).toBe(1)
})
