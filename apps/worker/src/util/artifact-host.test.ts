import { describe, expect, it } from 'vitest'
import { artifactHostUrl, isBlockedByArtifactHost } from './artifact-host'

const APP = 'https://ctx.example'
const ART = 'https://artifacts.example'
const env = (artifact?: string) => ({
  PUBLIC_BASE_URL: APP,
  MCP_PUBLIC_URL: 'https://mcp.example',
  ARTIFACT_PUBLIC_URL: artifact
})
const blocked = (url: string, artifact?: string) =>
  isBlockedByArtifactHost(new Request(url), env(artifact))

describe('artifactHostUrl', () => {
  it('is off when unset, invalid, plain http, or shared with another surface', () => {
    for (const bad of [
      undefined,
      '',
      'nonsense',
      'http://artifacts.example',
      APP,
      'https://mcp.example'
    ])
      expect(artifactHostUrl(env(bad)), String(bad)).toBeNull()
    // Another port is the same host as far as cookies are concerned.
    expect(artifactHostUrl(env('https://ctx.example:8443'))).toBeNull()
  })
  it('normalises to an origin', () => {
    expect(artifactHostUrl(env(`${ART}/`))).toBe(ART)
  })
})

describe('isBlockedByArtifactHost', () => {
  it('lets the artifact host serve only /_artifact/*', () => {
    expect(blocked(`${ART}/_artifact/view/x`, ART)).toBe(false)
    for (const p of [
      '/',
      '/api/me',
      '/idp/github',
      '/oauth/token',
      '/mcp',
      '/collab/d',
      '/_artifactx'
    ])
      expect(blocked(ART + p, ART), p).toBe(true)
  })
  it('keeps /_artifact/* off every other host, configured or not', () => {
    for (const cfg of [ART, undefined, APP]) {
      expect(blocked(`${APP}/_artifact/view/x`, cfg)).toBe(true)
      expect(blocked(`${APP}/api/me`, cfg)).toBe(false)
    }
  })
})
