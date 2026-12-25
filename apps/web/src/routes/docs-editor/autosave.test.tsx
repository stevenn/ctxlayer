import { forwardRef, useImperativeHandle } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, render, screen, waitFor } from '@testing-library/react'
import { MantineProvider } from '@mantine/core'
import { RouterProvider, createMemoryRouter } from 'react-router-dom'
import type * as Y from 'yjs'
import { DialogProvider } from '../../lib/dialogs'

// Leaving the editor right after an edit sends the last edits, never an empty
// doc. The editor and its socket are stand-ins; the save flow is the real one.

const { BLOCKS, collab, putDocContent } = vi.hoisted(() => ({
  BLOCKS: [{ type: 'paragraph', content: 'last words' }],
  collab: { doc: null as Y.Doc | null },
  putDocContent: vi.fn().mockResolvedValue({})
}))

vi.mock('../../lib/api', async (original) => ({
  ...(await original<typeof import('../../lib/api')>()),
  putDocContent,
  fetchMe: vi.fn().mockResolvedValue({
    id: 'u_1',
    email: 'op@example.com',
    name: 'Op',
    role: 'user',
    idp: 'github'
  }),
  fetchDocContent: vi.fn().mockResolvedValue({ blocks: [] }),
  fetchDoc: vi.fn().mockResolvedValue({
    id: 'd_1',
    title: 'Spec',
    slug: 'spec',
    folder: null,
    gitSourceId: null,
    gitSourceSlug: null,
    gitSourceName: null,
    createdAt: 1_700_000_000,
    updatedAt: 1_700_000_500,
    createdBy: null,
    updatedBy: null,
    lockedAt: null,
    lockedBy: null,
    currentRevId: null,
    docType: null,
    description: null,
    resource: null,
    canEdit: true,
    canShare: false,
    canLock: false
  })
}))

vi.mock('../../lib/yjs-ws-provider', () => ({
  CollabWSProvider: class {
    awareness = { setLocalState: () => {}, getStates: () => new Map() }
    constructor(_url: string, doc: Y.Doc) {
      collab.doc = doc
    }
    onStatus() {
      return () => {}
    }
    destroy() {}
  }
}))

vi.mock('../../components/editor/blocknote-editor', () => ({
  BlockNoteEditor: forwardRef(function FakeEditor(_props, ref) {
    useImperativeHandle(ref, () => ({ getBlocks: () => BLOCKS }))
    return <div>fake editor</div>
  })
}))
vi.mock('../../components/editor/tag-pane', () => ({ TagPane: () => null }))
vi.mock('./DocAttachmentsRail', () => ({ DocAttachmentsRail: () => null }))
vi.mock('./DocLinksRail', () => ({ DocLinksRail: () => null }))

import * as editorRoute from './index'

const Editor = Object.values(editorRoute)[0] as React.ComponentType

describe('autosave on leaving the editor', () => {
  beforeEach(() => putDocContent.mockClear())

  it('sends the edited content, not an empty doc', async () => {
    const router = createMemoryRouter([{ path: '/docs/:id/edit', element: <Editor /> }], {
      initialEntries: ['/docs/d_1/edit']
    })
    const view = render(
      <MantineProvider>
        <DialogProvider>
          <RouterProvider router={router} />
        </DialogProvider>
      </MantineProvider>
    )
    await screen.findByText('fake editor')
    act(() => collab.doc?.getMap('any').set('edit', 1))
    view.unmount()
    await waitFor(() => expect(putDocContent).toHaveBeenCalled())
    expect(putDocContent.mock.calls.map((call) => call[1])).toEqual([{ blocks: BLOCKS }])
  })
})
