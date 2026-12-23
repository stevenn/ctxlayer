import { expect, it } from 'vitest'
import { mentionBeing, mentionEndingAt, mentionPieces } from './mention-text'

it('knows when a name is being typed', () => {
  const being = (text: string, picked: string[] = []) => mentionBeing(text, text.length, picked)
  expect(being('Hi @jo')).toEqual({ at: 3, query: 'jo' })
  expect(being('@jose ma')).toEqual({ at: 0, query: 'jose ma' })
  expect(being('(@jo')).toEqual({ at: 1, query: 'jo' })
  expect(being('mail ann@example')).toBeNull()
  expect(being('Hi @ jo')).toBeNull()
  expect(being('@jo\nnext')).toBeNull()
  expect(being('@Ann Peeters and', ['Ann Peeters'])).toBeNull()
  expect(mentionBeing('@jo later', 3, [])).toEqual({ at: 0, query: 'jo' })
})

it('splits a text at its mentions, and loses nothing', () => {
  const text = 'a@b @Ann, @Ann Peeters @Bob'
  const pieces = mentionPieces(text, ['Ann', 'Ann Peeters'])
  expect(pieces.map((p) => p.text).join('')).toBe(text)
  expect(pieces.filter((p) => p.mention).map((p) => p.text)).toEqual(['@Ann', '@Ann Peeters'])
  expect(mentionPieces(text, [])).toEqual([{ text, mention: false }])
})

it('finds the mention right before the caret', () => {
  const text = 'Hi @Ann Peeters, @Ann'
  const labels = ['Ann', 'Ann Peeters']
  expect(mentionEndingAt(text, 15, labels)).toBe(3)
  expect(mentionEndingAt(text, text.length, labels)).toBe(17)
  expect(mentionEndingAt(text, 7, labels)).toBeNull()
  expect(mentionEndingAt(text, 16, labels)).toBeNull()
})
