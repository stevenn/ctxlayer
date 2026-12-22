import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
// @ts-expect-error plain .mjs deploy helper, no type declarations
import * as assetHeaders from '../../../scripts/asset-headers.mjs'

const { artifactUrlFromToml, withAssetHsts, withFrameSrc } = assetHeaders as {
  artifactUrlFromToml: (toml: string) => string
  withAssetHsts: (headers: string) => string
  withFrameSrc: (headers: string, artifactUrl: string) => string
}

const root = new URL('../../../', import.meta.url)
const committed = readFileSync(new URL('apps/web/public/_headers', root), 'utf8')
const frameSrc = (h: string) =>
  h.match(/^\s+Content-Security-Policy:.*frame-src ([^;]+);/m)?.[1]
const deploy = (h: string, url: string) => withFrameSrc(withAssetHsts(h), url)

describe('deploy-time _headers', () => {
  it('gives each of several deploys from one build its own frame-src', () => {
    const first = deploy(committed, 'https://artifacts.one.example')
    expect(frameSrc(first)).toBe('https://artifacts.one.example')
    const second = deploy(first, 'https://artifacts.two.example/')
    expect(frameSrc(second)).toBe('https://artifacts.two.example')
    expect(second).not.toContain('one.example')
    // …and a deployment without an artifact host does not inherit one.
    const third = deploy(second, '')
    expect(frameSrc(third)).toBe("'none'")
    expect(third.match(/Strict-Transport-Security/g)).toHaveLength(1)
  })

  it('leaves every other directive alone', () => {
    expect(withFrameSrc(committed, '')).toBe(committed)
  })

  it('refuses a file without a frame-src instead of deploying a dead viewer', () => {
    expect(() => withFrameSrc("/*\n  Content-Security-Policy: default-src 'self'\n", '')).toThrow()
  })

  it('reads the artifact host from a wrangler config', () => {
    expect(artifactUrlFromToml('[vars]\nARTIFACT_PUBLIC_URL = "https://a.example"\n')).toBe(
      'https://a.example'
    )
    expect(artifactUrlFromToml('# ARTIFACT_PUBLIC_URL = "https://no.example"\n')).toBe('')
    // The committed template stays generic: feature off.
    expect(artifactUrlFromToml(readFileSync(new URL('wrangler.toml', root), 'utf8'))).toBe('')
  })
})
