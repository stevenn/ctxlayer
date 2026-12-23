import { describe, expect, it } from 'vitest'
import { artifactLevel, atLeast, type AccessFields } from './artifact-access'

const row = (over: Partial<AccessFields> = {}): AccessFields => ({
  created_by: 'owner',
  visibility: 'private',
  grant_level: null,
  ...over
})

describe('artifactLevel', () => {
  it('is the highest of ownership, role, grant and organization', () => {
    const cases: [Partial<AccessFields>, string, string, string | null][] = [
      [{}, 'someone', 'user', null],
      [{ visibility: 'org' }, 'someone', 'user', 'view'],
      [{ grant_level: 'view' }, 'someone', 'user', 'view'],
      [{ grant_level: 'comment', visibility: 'org' }, 'someone', 'user', 'comment'],
      [{ grant_level: 'edit', visibility: 'org' }, 'someone', 'user', 'edit'],
      [{}, 'owner', 'user', 'owner'],
      [{ grant_level: 'view' }, 'owner', 'user', 'owner'],
      [{}, 'someone', 'admin', 'owner'],
      [{ grant_level: 'view' }, 'someone', 'admin', 'owner']
    ]
    for (const [fields, user, role, level] of cases) {
      expect(artifactLevel(row(fields), user, role), JSON.stringify([fields, user, role])).toBe(
        level
      )
    }
  })

  it('gives nobody ownership of an artifact without an owner', () => {
    expect(artifactLevel(row({ created_by: null }), 'someone', 'user')).toBeNull()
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
