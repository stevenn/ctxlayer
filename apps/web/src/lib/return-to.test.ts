import { describe, expect, it } from 'vitest'
import { readReturnTo, signInPath } from './return-to'

const read = (path: string) => readReturnTo(new URL(path, 'https://app.test').searchParams)

describe('return after sign-in', () => {
  it('carries an artifact address', () => {
    expect(read(signInPath('/a/0123abc'))).toBe('/a/0123abc')
  })
  it('ignores everything else', () => {
    for (const bad of [
      '//evil.test',
      '/\\evil.test',
      'https://evil.test',
      '/a/x/../../y',
      '/a/',
      '/app'
    ])
      expect(read(signInPath(bad)), bad).toBeNull()
    expect(read('/sign-in')).toBeNull()
  })
})
