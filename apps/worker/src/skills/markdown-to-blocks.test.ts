import { describe, it, expect } from 'vitest'
import { markdownToBlocks } from './markdown-to-blocks'
import { renderBlocksToMarkdown } from '../rag/markdown'

const TABLE = [
  '| Good Constraint | Bad Constraint |',
  '| --- | --- |',
  '| "Follow error handling patterns" | "Write good code" |',
  '| `retry(3)` on network calls | vague advice |'
].join('\n')

describe('markdownToBlocks — pipe tables', () => {
  it('parses a GFM pipe table into a table block (BlockNote 0.51 tableCell shape)', () => {
    const blocks = markdownToBlocks(TABLE)
    expect(blocks).toHaveLength(1)
    const table = blocks[0]!
    expect(table.type).toBe('table')
    const content = table.content as { type: string; rows: Array<{ cells: unknown[] }> }
    expect(content.type).toBe('tableContent')
    // Header + 2 body rows; the separator row is dropped.
    expect(content.rows).toHaveLength(3)
    expect(content.rows[0]!.cells[0]).toEqual({
      type: 'tableCell',
      props: {},
      content: [{ type: 'text', text: 'Good Constraint', styles: {} }]
    })
  })

  it('round-trips a table through renderBlocksToMarkdown unchanged', () => {
    expect(renderBlocksToMarkdown(markdownToBlocks(TABLE))).toBe(TABLE)
  })

  it('parses inline styles inside cells', () => {
    const blocks = markdownToBlocks('| `code` | **bold** |\n| --- | --- |')
    const content = blocks[0]!.content as {
      rows: Array<{ cells: Array<{ content: Array<{ text: string; styles: object }> }> }>
    }
    expect(content.rows[0]!.cells[0]!.content).toEqual([
      { type: 'text', text: 'code', styles: { code: true } }
    ])
    expect(content.rows[0]!.cells[1]!.content).toEqual([
      { type: 'text', text: 'bold', styles: { bold: true } }
    ])
  })

  it('accepts alignment colons in the separator row', () => {
    const blocks = markdownToBlocks('| a | b | c |\n|:---|---:|:---:|\n| 1 | 2 | 3 |')
    expect(blocks).toHaveLength(1)
    expect(blocks[0]!.type).toBe('table')
  })

  it('parses a header-plus-separator table with no body rows', () => {
    const md = '| a | b |\n| --- | --- |'
    const blocks = markdownToBlocks(md)
    expect(blocks[0]!.type).toBe('table')
    expect((blocks[0]!.content as { rows: unknown[] }).rows).toHaveLength(1)
    expect(renderBlocksToMarkdown(blocks)).toBe(md)
  })

  it('leaves a pipe line without a separator row as a paragraph', () => {
    const blocks = markdownToBlocks('| just some | pipes')
    expect(blocks).toHaveLength(1)
    expect(blocks[0]!.type).toBe('paragraph')
  })

  it('does not swallow a table into a preceding paragraph (the collapse regression)', () => {
    const blocks = markdownToBlocks(`intro line\n${TABLE}`)
    expect(blocks.map((b) => b.type)).toEqual(['paragraph', 'table'])
  })

  it('stops the table at a blank line and parses what follows', () => {
    const blocks = markdownToBlocks(`${TABLE}\n\nafter the table`)
    expect(blocks.map((b) => b.type)).toEqual(['table', 'paragraph'])
  })
})

describe('markdownToBlocks — nested lists', () => {
  const render = (md: string) => renderBlocksToMarkdown(markdownToBlocks(md))

  it('nests bullets in a numbered step, and keeps counting after it', () => {
    const md = ['1. Sort it:', '   - `one`', '   - two', '2. Ask.', '3. Tell.'].join('\n')
    const blocks = markdownToBlocks(md)
    expect(blocks.map((b) => b.type)).toEqual(Array(3).fill('numberedListItem'))
    expect(blocks[0]!.children?.map((b) => b.type)).toEqual(Array(2).fill('bulletListItem'))
    expect(render(md)).toBe('1. Sort it:\n  - `one`\n  - two\n\n2. Ask.\n\n3. Tell.')
  })

  it('reads back what it was rendered to, however deep', () => {
    const once = render('- a\n  1. b\n     - c\n     - d\n  2. e\n- f')
    expect(once).toBe('- a\n  1. b\n    - c\n    - d\n  2. e\n\n- f')
    expect(render(once)).toBe(once)
  })

  it('nests across blank lines and tabs', () => {
    const expected = '- a\n  - b\n  - c\n\n- d'
    expect(render('- a\n\n  - b\n\n  - c\n\n- d')).toBe(expected)
    expect(render('- a\n\t- b\n\t- c\n- d')).toBe(expected)
  })

  it('takes a one-space difference as the same level', () => {
    expect(markdownToBlocks('- a\n - b\n- c')).toHaveLength(3)
  })

  it('keeps a wrapped item together', () => {
    expect(render('- a long\n  item\n  - nested\n    too\n- b')).toBe(
      '- a long item\n  - nested too\n\n- b'
    )
  })

  it('ends the list at other text', () => {
    const md = '- a\n  - b\n\nText.\n\n1. c'
    expect(render(md)).toBe(md)
    expect(render('Intro:\n- a\n  - b')).toBe('Intro:\n\n- a\n  - b')
  })
})
