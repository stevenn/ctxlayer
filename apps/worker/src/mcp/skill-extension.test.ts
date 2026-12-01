import { describe, it, expect, vi } from 'vitest'
import { renderSkillMd } from '../skills/skill-md'
import { skillEntryFor, skillMdUri, slugOfSkillUri } from './skill-extension'

const md = (slug: string, description: string) =>
  renderSkillMd({ slug, name: slug, description, triggerText: '', bodyMd: '# Body' })

const sha256 = async (text: string) => {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return `sha256:${Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('')}`
}

describe('skill:// URIs', () => {
  it('round-trips a slug', () => {
    expect(skillMdUri('sk-linear-practices')).toBe('skill://sk-linear-practices/SKILL.md')
    expect(slugOfSkillUri('skill://sk-linear-practices/SKILL.md')).toBe('sk-linear-practices')
  })

  it.each([
    'skill://index.json',
    'skill://sk-a/OTHER.md',
    'skill://sk-a/nested/SKILL.md',
    'skill://sk-a/SKILL.md?x=1',
    'mcp://ctxlayer/skills/sk-a'
  ])('does not treat %s as a skill', (uri) => {
    expect(slugOfSkillUri(uri)).toBeUndefined()
  })
})

describe('skillEntryFor', () => {
  it('describes exactly the bytes served: frontmatter, digest and size', async () => {
    const text = md('sk-demo', 'Use for: demos, with a colon')
    const entry = await skillEntryFor('sk-demo', text)
    expect(entry).toEqual({
      uri: 'skill://sk-demo/SKILL.md',
      frontmatter: { name: 'sk-demo', description: 'Use for: demos, with a colon' },
      resources: [
        {
          uri: 'skill://sk-demo/SKILL.md',
          digest: await sha256(text),
          size: new TextEncoder().encode(text).byteLength
        }
      ]
    })
  })

  it.each(['42', 'true', '- not a list', 'tab\there', 'multi\nline', 'ünïcode — dash'])(
    'keeps description %j a string through the frontmatter',
    async (description) => {
      const entry = await skillEntryFor('sk-demo', md('sk-demo', description))
      expect(entry?.frontmatter.description).toBe(description)
    }
  )

  it.each([
    ['a grandfathered slug that is not a skill name', 'Linear_Practices', 'fine'],
    ['a description over 1024 characters', 'sk-long', 'x'.repeat(1025)],
    ['an empty description', 'sk-empty', '']
  ])('leaves out %s, with a warning', async (_label, slug, description) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(await skillEntryFor(slug, md(slug, description))).toBeUndefined()
    expect(warn).toHaveBeenCalledOnce()
    warn.mockRestore()
  })
})
