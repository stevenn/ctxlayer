import { describe, expect, it } from 'vitest'
import type { Env } from '../env'
import { appRedirect } from './common'

const env = { PUBLIC_BASE_URL: 'https://ctx.example' } as Env
const to = (path: string) => appRedirect(env, path).headers.get('location')

describe('appRedirect', () => {
  it('follows a path on this app', () => {
    expect(to('/a/0123abc?x=1')).toBe('https://ctx.example/a/0123abc?x=1')
  })
  it('never leaves this app', () => {
    for (const bad of [
      '//evil.test',
      '/\\evil.test',
      '/\t/evil.test',
      'https://evil.test',
      '//',
      ''
    ])
      expect(to(bad), bad).toBe('https://ctx.example/app/docs')
  })
})
