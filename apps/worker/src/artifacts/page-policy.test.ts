import { describe, expect, it } from 'vitest'
import { artifactPageHeaders, asDocument } from './page-policy'

const enc = (s: string) => new TextEncoder().encode(s)
const doc = (s: string) =>
  new TextDecoder('utf-8', { ignoreBOM: true, fatal: false }).decode(asDocument(enc(s)))

describe('artifactPageHeaders', () => {
  const csp = artifactPageHeaders('https://ctx.example/')['content-security-policy']

  it('keeps the page in an opaque origin with no way to send data out', () => {
    expect(csp).toMatch(/^sandbox /)
    expect(csp).not.toContain('allow-same-origin')
    expect(csp).not.toContain('allow-top-navigation')
    for (const d of ["default-src 'none'", "connect-src 'none'", "form-action 'none'"])
      expect(csp).toContain(d)
    expect(csp).toContain('img-src data: blob:;')
  })

  it('can be framed by the app only', () => {
    expect(csp).toMatch(/frame-ancestors https:\/\/ctx\.example$/)
  })
})

describe('asDocument', () => {
  it('leaves a complete document byte-identical', () => {
    for (const s of [
      '<!doctype html><p>x',
      '\n <!-- a -->\n<!DOCTYPE HTML><p>x',
      '\uFEFF<!doctype html>x'
    ])
      expect(doc(s)).toBe(s)
  })
  it('adds doctype, charset and viewport to a fragment', () => {
    const out = doc('<title>Hi</title><p>é</p>')
    expect(out).toMatch(/^<!doctype html><meta charset="utf-8"><meta name="viewport"/)
    expect(out.endsWith('<title>Hi</title><p>é</p>')).toBe(true)
  })
  it('drops a BOM that would become page text', () => {
    expect(doc('\uFEFF<p>x')).not.toContain('\uFEFF')
  })
})
