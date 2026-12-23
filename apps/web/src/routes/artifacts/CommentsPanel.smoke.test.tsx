import { MantineProvider } from '@mantine/core'
import type { ArtifactComments, ArtifactCommentThread, ArtifactQuote } from '@ctxlayer/shared'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useState } from 'react'
import { useLoad } from '../../lib/use-load'
import { beforeEach, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({
  deleteArtifactComment: vi.fn(),
  editArtifactComment: vi.fn(),
  fetchArtifactComments: vi.fn(),
  markArtifactCommentsRead: vi.fn(),
  postArtifactComment: vi.fn(),
  resolveArtifactThread: vi.fn()
}))
vi.mock('../../lib/api', () => api)
const confirm = vi.hoisted(() => vi.fn())
vi.mock('../../lib/dialogs', () => ({ useDialogs: () => ({ confirm }) }))

import { CommentsPanel } from './CommentsPanel'

const thread = (over: Partial<ArtifactCommentThread>): ArtifactCommentThread => ({
  id: 't1',
  seq: 1,
  author: { id: 'u2', email: 'ben@example.com', name: 'Ben' },
  viaAgent: false,
  text: 'text',
  createdAt: 1,
  editedAt: null,
  deleted: false,
  onEarlierVersion: false,
  mine: false,
  canDelete: false,
  canResolve: false,
  resolvedAt: null,
  resolvedBy: null,
  replies: [],
  ...over
})
const onSeen = vi.fn().mockResolvedValue(undefined)

const quote = { text: 'the total', prefix: 'is ', suffix: ' now' }
const onShow = vi.fn()
const onDraft = vi.fn()

/** The panel with what the viewer gives it. */
function Panel({ found, selected }: { found: string[] | null; selected: ArtifactQuote | null }) {
  const [quote, setQuote] = useState(selected)
  const { data, reload } = useLoad<ArtifactComments>(() => api.fetchArtifactComments(), [])
  return (
    <CommentsPanel
      artifactId="a1"
      data={data}
      reload={reload}
      quote={quote}
      onQuote={setQuote}
      onDraft={onDraft}
      active={null}
      found={found}
      onShow={onShow}
      onSeen={onSeen}
      onClose={() => {}}
    />
  )
}

function show(
  threads: ArtifactCommentThread[],
  lastReadSeq = 0,
  lastSeq = 9,
  page: { found?: string[]; selected?: ArtifactQuote } = {}
) {
  api.fetchArtifactComments.mockResolvedValue({ threads, lastReadSeq, lastSeq })
  render(
    <MantineProvider env="test">
      <Panel found={page.found ?? null} selected={page.selected ?? null} />
    </MantineProvider>
  )
}

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn()
  vi.clearAllMocks()
  for (const f of Object.values(api)) f.mockResolvedValue(undefined)
})

it('shows text as text, with where it came from, and only the allowed buttons', async () => {
  show([thread({ text: '<img src=x onerror=alert(1)>', viaAgent: true, onEarlierVersion: true })])
  await screen.findByText('<img src=x onerror=alert(1)>')
  expect(document.querySelector('img')).toBeNull()
  screen.getByText('posted through an agent, on an earlier version')
  expect(screen.queryByRole('button', { name: /^Options for/ })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Resolve' })).toBeNull()
})

it('marks what it showed as seen, and keeps "New" while open', async () => {
  show([thread({ id: 't2', seq: 5, text: 'fresh' }), thread({ seq: 2, text: 'old' })], 3)
  await screen.findByText('fresh')
  await waitFor(() => expect(onSeen).toHaveBeenCalledTimes(1))
  expect(api.markArtifactCommentsRead).toHaveBeenCalledWith('a1', 9)
  expect(screen.getAllByText('New')).toHaveLength(1)

  api.fetchArtifactComments.mockResolvedValue({
    threads: [thread({ id: 't2', seq: 5, text: 'fresh, changed' })],
    lastReadSeq: 9,
    lastSeq: 9
  })
  fireEvent.focus(window)
  await screen.findByText('fresh, changed')
  expect(screen.getAllByText('New')).toHaveLength(1)
  expect(api.markArtifactCommentsRead).toHaveBeenCalledTimes(1)
})

it('keeps the text when posting fails, and clears it when it works', async () => {
  show([])
  const box = (await screen.findByLabelText('New comment')) as HTMLTextAreaElement
  fireEvent.change(box, { target: { value: ' hello ' } })
  api.postArtifactComment.mockRejectedValueOnce(new Error('offline'))
  fireEvent.click(screen.getByRole('button', { name: 'Comment' }))
  expect((await screen.findByRole('alert')).textContent).toContain('Comment failed')
  expect(box.value).toBe(' hello ')
  fireEvent.click(screen.getByRole('button', { name: 'Comment' }))
  await waitFor(() => expect(box.value).toBe(''))
  expect(api.postArtifactComment).toHaveBeenLastCalledWith('a1', 'hello', {})
})

it('replies, edits, resolves, and deletes only after a confirmation', async () => {
  show([thread({ mine: true, canDelete: true, canResolve: true })])
  const pick = async (item: string) => {
    const options = screen.getByRole('button', { name: 'Options for the comment by Ben' })
    await waitFor(() => expect(options).toBeEnabled())
    fireEvent.click(options)
    fireEvent.click(await screen.findByRole('menuitem', { name: item }))
  }
  fireEvent.click(await screen.findByRole('button', { name: 'Reply' }))
  fireEvent.change(screen.getByLabelText('Your reply'), { target: { value: 'yes' } })
  fireEvent.click(screen.getByRole('button', { name: 'Reply' }))
  await waitFor(() =>
    expect(api.postArtifactComment).toHaveBeenCalledWith('a1', 'yes', { threadId: 't1' })
  )

  await pick('Edit')
  fireEvent.change(screen.getByLabelText('Change comment'), { target: { value: 'better' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  await waitFor(() => expect(api.editArtifactComment).toHaveBeenCalledWith('a1', 't1', 'better'))

  await waitFor(() => expect(screen.getByRole('button', { name: 'Resolve' })).toBeEnabled())
  fireEvent.click(screen.getByRole('button', { name: 'Resolve' }))
  await waitFor(() => expect(api.resolveArtifactThread).toHaveBeenCalledWith('a1', 't1', true))

  confirm.mockResolvedValueOnce(false).mockResolvedValueOnce(true)
  await pick('Delete…')
  await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1))
  expect(api.deleteArtifactComment).not.toHaveBeenCalled()
  await pick('Delete…')
  await waitFor(() => expect(api.deleteArtifactComment).toHaveBeenCalledWith('a1', 't1'))
})

it('hides resolved threads until asked', async () => {
  show([thread({ text: 'done', resolvedAt: 5 })])
  await screen.findByText(/^No open comments\./)
  expect(screen.queryByText('done')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Show resolved (1)' }))
  screen.getByText('done')
})

it('posts a comment on selected text once, then on the whole page again', async () => {
  show([], 0, 0, { selected: quote })
  const box = await screen.findByLabelText('New comment')
  // Or a page could have the person's next keys typed here.
  expect(document.activeElement).not.toBe(box)
  screen.getByText('the total')
  fireEvent.change(box, { target: { value: 'why?' } })
  expect(onDraft).toHaveBeenLastCalledWith(true)
  fireEvent.click(screen.getByRole('button', { name: 'Comment' }))
  await waitFor(() => expect(api.postArtifactComment).toHaveBeenCalledWith('a1', 'why?', { quote }))
  await waitFor(() => expect(screen.queryByText('the total')).toBeNull())
  expect(onDraft).toHaveBeenLastCalledWith(false)
})

it('leads to the text on the page, or says that it is gone', async () => {
  const gone = { ...quote, text: '<b>old</b>' }
  show([thread({ id: 't1', quote }), thread({ id: 't2', quote: gone })], 9, 9, { found: ['t1'] })
  fireEvent.click(await screen.findByRole('button', { name: 'the total' }))
  expect(onShow).toHaveBeenCalledWith('t1')
  expect(screen.getByRole('button', { name: '<b>old</b>' })).toBeDisabled()
  expect(screen.getAllByText(/^This text is not in the version/)).toHaveLength(1)
})
