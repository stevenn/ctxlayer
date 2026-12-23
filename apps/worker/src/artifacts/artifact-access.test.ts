import { describe, expect, it } from 'vitest'
import { artifactLevel, atLeast, type AccessFields } from './artifact-access'

const row = (over: Partial<AccessFields> = {}): AccessFields => ({
  created_by: 'owner',
  visibility: 'private',
  grant_level: null,
  ...over
})

describe('artifactLevel', () => {
  it('is the highest of ownership, grant and organization', () => {
    const cases: [Partial<AccessFields>, string, string | null][] = [
      [{}, 'someone', null],
      [{ visibility: 'org' }, 'someone', 'view'],
      [{ grant_level: 'view' }, 'someone', 'view'],
      [{ grant_level: 'comment', visibility: 'org' }, 'someone', 'comment'],
      [{ grant_level: 'edit', visibility: 'org' }, 'someone', 'edit'],
      [{}, 'owner', 'owner'],
      [{ grant_level: 'view' }, 'owner', 'owner']
    ]
    for (const [fields, user, level] of cases) {
      expect(artifactLevel(row(fields), user), JSON.stringify([fields, user])).toBe(
        level
      )
    }
  })

  it('gives nobody ownership of an artifact without an owner', () => {
    expect(artifactLevel(row({ created_by: null }), 'someone')).toBeNull()
  })
})

describe('atLeast', () => {
  it('orders the levels', () => {
    expect(atLeast('edit', 'view')).toBe(true)
    expect(atLeast('edit', 'edit')).toBe(true)
    expect(atLeast('comment', 'edit')).toBe(false)
    expect(atLeast('edit', 'owner')).toBe(false)
    expect(atLeast(null, 'view')).toBe(false)
  })
})
