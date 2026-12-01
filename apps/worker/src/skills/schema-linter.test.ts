import { describe, expect, it, vi, beforeEach } from 'vitest'

// The linter pulls the skill's attachments + each attached upstream's cached
// catalogue from D1; mock both so the test drives the reference-matching
// logic directly. `renderBlocksToMarkdown` is mocked too (these tests pass
// pre-rendered strings, so it is never invoked) to keep the module load
// node-only. `collapseSlugPrefix` (shared, pure) is left REAL — it's the
// mangled↔native mapping under test.
vi.mock('../db/queries/skill-attachments', () => ({ listAttachmentsForSkill: vi.fn() }))
vi.mock('../db/queries/upstream-tools', () => ({ listCachedTools: vi.fn() }))
vi.mock('../rag/markdown', () => ({ renderBlocksToMarkdown: vi.fn(() => '') }))
// The caller-scoped half of the scope: which upstreams the caller can see,
// and the per-tool ACL on them. `isToolAllowed` (shared, pure) is left REAL.
vi.mock('../db/queries/upstreams', () => ({ listUpstreamsVisibleToUserBySlugs: vi.fn() }))
vi.mock('../db/queries/tool-access', () => ({
  accessKey: (upstreamId: string, toolName: string) => `${upstreamId}\u0000${toolName}`,
  indexToolAccess: vi.fn(),
  listToolAccessForUpstream: vi.fn(async () => []),
  resolveUserPrincipals: vi.fn(async () => ({
    teams: new Set<string>(),
    products: new Set<string>(),
    roles: new Set<string>()
  }))
}))

import { lintSkillBody } from './schema-linter'
import { listAttachmentsForSkill, type SkillAttachmentRow } from '../db/queries/skill-attachments'
import { listCachedTools, type UpstreamToolRow } from '../db/queries/upstream-tools'
import { listUpstreamsVisibleToUserBySlugs, type UpstreamServerRow } from '../db/queries/upstreams'
import { indexToolAccess } from '../db/queries/tool-access'
import type { Env } from '../env'

const mockedVisible = vi.mocked(listUpstreamsVisibleToUserBySlugs)
const mockedAcl = vi.mocked(indexToolAccess)
const mockedAttachments = vi.mocked(listAttachmentsForSkill)
const mockedTools = vi.mocked(listCachedTools)

function attach(upstream_slug: string, upstream_id: string): SkillAttachmentRow {
  return { skill_id: 'sk', upstream_id, upstream_slug, tool_name: '' }
}

function tool(upstream_id: string, tool_name: string): UpstreamToolRow {
  return {
    upstream_id,
    tool_name,
    description: null,
    input_schema: '{}',
    cached_at: 0,
    input_schema_hash: null,
    last_schema_change_at: null,
    last_diff_summary: null
  }
}

function setup(
  attachments: SkillAttachmentRow[],
  toolsByUpstream: Record<string, UpstreamToolRow[]>
): void {
  mockedAttachments.mockResolvedValue(attachments)
  mockedTools.mockImplementation(
    async (_env: Env, upstreamId: string) => toolsByUpstream[upstreamId] ?? []
  )
}

const env = {} as Env

beforeEach(() => {
  vi.clearAllMocks()
  mockedVisible.mockResolvedValue([])
  mockedAcl.mockReturnValue(new Map())
})

/** The caller can see these upstreams (slug → id). */
function visible(upstreams: Record<string, string>): void {
  mockedVisible.mockImplementation(async (_env, _userId, slugs) =>
    Object.entries(upstreams)
      .filter(([slug]) => slugs.includes(slug))
      .map(([slug, id]) => ({ slug, id }) as UpstreamServerRow)
  )
}

const user = { userId: 'alice', role: 'user' }

describe('lintSkillBody', () => {
  it('flags a valid hyphenated-slug mangled ref with the native name', async () => {
    // The headline case: `up-ado` is kebab-case, which the old
    // underscore-only slug pattern never matched.
    setup([attach('up-ado', 'ado-id')], {
      'ado-id': [tool('ado-id', 'wit_work_item'), tool('ado-id', 'repo_file')]
    })
    const out = await lintSkillBody(env, 'sk', 'First call `up-ado__wit_work_item` to fetch it.')
    expect(out).toEqual([
      {
        kind: 'mangled_reference',
        reference: 'up-ado__wit_work_item',
        upstreamSlug: 'up-ado',
        toolName: 'wit_work_item'
      }
    ])
  })

  it('recovers the native name through the slug-prefix collapse', async () => {
    // Native `notion-search` collapses to the callable `notion__search`;
    // the finding must point back at the RAW native name to migrate to.
    setup([attach('notion', 'notion-id')], { 'notion-id': [tool('notion-id', 'notion-search')] })
    const out = await lintSkillBody(env, 'sk', 'Use `notion__search`.')
    expect(out).toEqual([
      {
        kind: 'mangled_reference',
        reference: 'notion__search',
        upstreamSlug: 'notion',
        toolName: 'notion-search'
      }
    ])
  })

  it('matches multi-hyphen slugs', async () => {
    setup([attach('up-acme-ia-nl', 'y-id')], { 'y-id': [tool('y-id', 'list_nodes')] })
    const out = await lintSkillBody(env, 'sk', '`up-acme-ia-nl__list_nodes`')
    expect(out).toEqual([
      {
        kind: 'mangled_reference',
        reference: 'up-acme-ia-nl__list_nodes',
        upstreamSlug: 'up-acme-ia-nl',
        toolName: 'list_nodes'
      }
    ])
  })

  it('flags an unknown tool on an attached upstream', async () => {
    setup([attach('up-ado', 'ado-id')], { 'ado-id': [tool('ado-id', 'wit_work_item')] })
    const out = await lintSkillBody(env, 'sk', 'Call `up-ado__does_not_exist`.')
    expect(out).toEqual([
      {
        kind: 'unknown_tool',
        reference: 'up-ado__does_not_exist',
        upstreamSlug: 'up-ado',
        toolName: 'does_not_exist'
      }
    ])
  })

  it('ignores <slug>__ shapes whose slug is not an attached upstream', async () => {
    setup([attach('up-ado', 'ado-id')], { 'ado-id': [tool('ado-id', 'repo_file')] })
    const out = await lintSkillBody(env, 'sk', 'Unrelated `process__id` and `foo__bar` text.')
    expect(out).toEqual([])
  })

  it('dedupes repeated references', async () => {
    setup([attach('up-ado', 'ado-id')], { 'ado-id': [tool('ado-id', 'repo_file')] })
    const out = await lintSkillBody(env, 'sk', '`up-ado__repo_file` … later `up-ado__repo_file`')
    expect(out).toHaveLength(1)
  })

  it('returns [] when the skill has no attachments', async () => {
    setup([], {})
    const out = await lintSkillBody(env, 'sk', 'Body mentioning `up-ado__wit_work_item`.')
    expect(out).toEqual([])
    expect(mockedTools).not.toHaveBeenCalled()
  })

  describe('with a caller', () => {
    it('lints against upstreams the caller can see, with no attachment needed', async () => {
      // The non-admin case: only admins can attach, so before this a
      // user-authored skill was never linted at all.
      setup([], { 'ado-id': [tool('ado-id', 'repo_file')] })
      visible({ 'up-ado': 'ado-id' })
      const out = await lintSkillBody(env, 'sk', '`up-ado__repo_file` and `up-ado__nope`', user)
      expect(out.map((f) => f.kind)).toEqual(['mangled_reference', 'unknown_tool'])
    })

    it('says nothing about an upstream the caller cannot see, even an attached one', async () => {
      // Otherwise saving guesses would reveal which tools exist on an
      // upstream an admin never granted.
      setup([attach('up-secret', 'secret-id')], { 'secret-id': [tool('secret-id', 'real_tool')] })
      const out = await lintSkillBody(env, 'sk', '`up-secret__real_tool` `up-secret__guess`', user)
      expect(out).toEqual([])
      expect(mockedTools).not.toHaveBeenCalled()
    })

    it('reports an ACL-hidden tool exactly like a nonexistent one', async () => {
      setup([], { 'ado-id': [tool('ado-id', 'open_tool'), tool('ado-id', 'admin_tool')] })
      visible({ 'up-ado': 'ado-id' })
      mockedAcl.mockReturnValue(
        new Map([['ado-id\u0000admin_tool', [{ principalKind: 'role', principalId: 'r-admins' }]]])
      )
      const out = await lintSkillBody(env, 'sk', '`up-ado__admin_tool` `up-ado__missing`', user)
      expect(out.map((f) => f.kind)).toEqual(['unknown_tool', 'unknown_tool'])
    })

    it('still uses attachments for an admin', async () => {
      setup([attach('up-ado', 'ado-id')], { 'ado-id': [tool('ado-id', 'repo_file')] })
      const out = await lintSkillBody(env, 'sk', '`up-ado__repo_file`', {
        userId: 'root',
        role: 'admin'
      })
      expect(out.map((f) => f.kind)).toEqual(['mangled_reference'])
    })
  })
})
