import { describe, expect, it } from 'vitest'
import { parseSkillMd } from '@ctxlayer/shared'

describe('parseSkillMd', () => {
  it('reads name + description from frontmatter and leaves the rest as body', () => {
    const out = parseSkillMd(
      '---\nname: sk-deploy\ndescription: "When deploying: follow this."\n---\n\n# Deploy\n\nStep one.\n'
    )
    expect(out.name).toBe('sk-deploy')
    expect(out.description).toBe('When deploying: follow this.')
    expect(out.heading).toBe('Deploy')
    expect(out.body).toBe('# Deploy\n\nStep one.\n')
  })

  it('drops the export provenance comment', () => {
    const out = parseSkillMd(
      '---\nname: sk-a\ndescription: d\n---\n<!-- Exported from ctxlayer. -->\n\nBody.'
    )
    expect(out.body).toBe('Body.')
  })

  it('treats a file with no frontmatter as all body', () => {
    const out = parseSkillMd('Just steps.\n')
    expect(out).toEqual({ name: null, description: null, heading: null, body: 'Just steps.\n' })
  })

  it('survives malformed or non-string frontmatter', () => {
    expect(parseSkillMd('---\n: : :\n  - [\n---\nBody').body).toBe('Body')
    const out = parseSkillMd('---\nname: 42\ndescription: [a, b]\n---\nBody')
    expect(out.name).toBeNull()
    expect(out.description).toBeNull()
  })
})
