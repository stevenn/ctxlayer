import { env } from 'cloudflare:test'
import { beforeEach, describe, expect, it } from 'vitest'
import { DOC_LIMITS } from '@ctxlayer/shared'
import { addDocTags, listTagsForDoc, removeDocTags } from '../../src/db/queries/doc-tags'
import { getDocById, patchDoc } from '../../src/db/queries/docs'
import { getGitSourceById } from '../../src/db/queries/git-sources'
import { composeOkfExport, okfReattachForWriteBack } from '../../src/docs/okf'
import type { Env as WorkerEnv } from '../../src/env'
import { importGitFile } from '../../src/git/sync'
import { prepareWriteBackRedirect } from '../../src/git/writeback'
import { readSourceMarkdown, writeSourceMarkdown } from '../../src/storage/docs-r2'

/**
 * A repo file's frontmatter through import → edit → write-back: fields nobody
 * edited here come back exactly as they were, edited ones change, and a
 * re-sync follows the repo's own title and tag changes.
 */

// The test pool has no queue; an import only needs to be able to send to one.
const testEnv = {
  ...(env as unknown as WorkerEnv),
  DOC_REINDEX_QUEUE: { send: async () => {} }
} as unknown as WorkerEnv
const NOW = 1_780_000_000
const PATH = 'docs/guide.md'
const BODY = '# Guide\n\nStep one.\n'

const file = (raw: string, body = BODY) => `---\n${raw}\n---\n\n${body}`

async function importFile(text: string, docId?: string): Promise<string> {
  const source = await getGitSourceById(testEnv, 'gs-rt')
  if (!source) throw new Error('source not seeded')
  return importGitFile(testEnv, source, { path: PATH, text, blobSha: 'b' }, 'c', docId)
}

/** What a write-back of `body` would commit. */
async function writeBack(docId: string, body = BODY): Promise<string> {
  const text = (await readSourceMarkdown(testEnv, docId)) ?? ''
  return okfReattachForWriteBack(testEnv, docId, body, { text, path: PATH })
}

beforeEach(async () => {
  await testEnv.DB.batch([
    testEnv.DB.prepare('DELETE FROM doc_tags'),
    testEnv.DB.prepare('DELETE FROM git_pull_requests'),
    testEnv.DB.prepare('DELETE FROM documents'),
    testEnv.DB.prepare('DELETE FROM git_sources'),
    testEnv.DB.prepare(
      `INSERT INTO git_sources (id, slug, display_name, provider, branch, created_at, updated_at)
       VALUES ('gs-rt', 'gs-rt', 'GS RT', 'github', 'main', ?1, ?1)`
    ).bind(NOW)
  ])
})

describe('write-back leaves unedited frontmatter as it was', () => {
  const manyTags = Array.from({ length: DOC_LIMITS.tagCount + 5 }, (_, i) => `t${i}`)
  it.each([
    ['nested description', 'title: Guide\ndescription:\n  en: hi\n  nl: hoi'],
    ['nested tags', 'title: Guide\ntags:\n  area: web\n  level: 2'],
    ['multi-line description', 'title: Guide\ndescription: |\n  one\n\n\n  two'],
    ['description over the limit', `title: Guide\ndescription: ${'x'.repeat(DOC_LIMITS.description + 9)}`],
    ['more tags than the limit', `title: Guide\ntags: [${manyTags.join(', ')}]`],
    ['capitalised keys', 'Title: Guide\nOwner: jo'],
    ['no title', 'owner: jo # team lead\nlayout:   page'],
    ['invalid YAML', 'title: A: B\nowner: jo'],
    ['a list instead of keys', '- a\n- b']
  ])('%s', async (_name, raw) => {
    const id = await importFile(file(raw))
    const edited = '# Guide\n\nStep two.\n'
    expect(await writeBack(id, edited)).toBe(file(raw, edited))
  })
})

describe('write-back applies what was edited', () => {
  it('changes only the edited field', async () => {
    const id = await importFile(file('Title: Guide\ndescription: |\n  one\n  two\ntags: [a, b]'))
    await patchDoc(testEnv, id, { title: 'Manual' })
    expect(await writeBack(id)).toBe(
      file('Title: Manual\ndescription: |\n  one\n  two\ntags: [a, b]')
    )
  })

  it('adds a title when a doc without one is renamed', async () => {
    const id = await importFile(file('owner: jo'))
    await patchDoc(testEnv, id, { title: 'Manual' })
    expect(await writeBack(id)).toBe(file('owner: jo\ntitle: Manual'))
  })

  it('keeps tags past the limit when one is added and one removed', async () => {
    const tags = Array.from({ length: DOC_LIMITS.tagCount + 5 }, (_, i) => `t${i}`)
    const id = await importFile(file(`title: Guide\ntags: [${tags.join(', ')}]`))
    await removeDocTags(testEnv, id, ['t0'])
    await addDocTags(testEnv, id, ['new'])
    const lines = [...tags.slice(1), 'new'].map((t) => `  - ${t}`).join('\n')
    expect(await writeBack(id)).toBe(file(`title: Guide\ntags:\n${lines}`))
  })

  it('keeps a rename that an earlier PR already put in the file', async () => {
    const id = await importFile(file('owner: jo'))
    await patchDoc(testEnv, id, { title: 'Manual' })
    const proposed = await writeBack(id)
    await writeSourceMarkdown(testEnv, id, proposed)
    expect(await writeBack(id)).toBe(proposed)
  })

  it('refuses with its own code when the YAML is invalid', async () => {
    const id = await importFile(file('title: A: B'))
    await patchDoc(testEnv, id, { title: 'Manual' })
    const out = await prepareWriteBackRedirect(testEnv, id, { actorId: 'u-1', markdown: BODY })
    expect(out).toEqual({ ok: false, status: 422, error: 'frontmatter_invalid' })
  })
})

describe('re-sync follows the repo', () => {
  it('takes over a new title and drops a removed tag, keeping tags added here', async () => {
    const id = await importFile(file('title: Guide\ntags: [a, b]'))
    await addDocTags(testEnv, id, ['mine'])
    await importFile(file('title: Handbook\ntags: [a]'), id)
    expect((await getDocById(testEnv, id))?.title).toBe('Handbook')
    expect((await listTagsForDoc(testEnv, id)).tags.sort()).toEqual(['a', 'mine'])
  })

  it('keeps a title that was changed here', async () => {
    const id = await importFile(file('title: Guide'))
    await patchDoc(testEnv, id, { title: 'Manual' })
    await importFile(file('title: Handbook'), id)
    expect((await getDocById(testEnv, id))?.title).toBe('Manual')
  })
})

describe('export', () => {
  it('still works when the YAML is invalid', async () => {
    const id = await importFile(file('title: A: B'))
    expect((await composeOkfExport(testEnv, id))?.markdown).toBe(file('title: A: B'))
  })

  it('keeps nested values while adding the export-only keys', async () => {
    const id = await importFile(file('title: Guide\ndescription:\n  en: hi'))
    const out = (await composeOkfExport(testEnv, id))?.markdown ?? ''
    expect(out).toContain('description:\n  en: hi\n')
    expect(out).toContain('type: Document\n')
    expect(out).toContain('timestamp:')
  })
})
