/**
 * The MCP Skills extension (`io.modelcontextprotocol/skills`, SEP-2640):
 * published org skills served as Agent Skills, so a host that implements the
 * extension lists them in its own skill registry and loads them on demand.
 *
 * The extension is specified against protocol revision 2026-07-28, so it is
 * served on the STATELESS lane only (`attachSkillsExtension`): `skills/list`
 * and `skills/get` return each skill's frontmatter plus a `{uri, digest,
 * size}` manifest, and `resources/read` returns the same bytes. The session
 * lane (2025-era clients, SDK v1) cannot serve those methods and must not
 * declare the extension; it keeps `skill://{slug}/SKILL.md` as an ordinary
 * resource (`registerSkillUriResource`), which is all the spec asks of a
 * server towards a client that does not implement the extension.
 *
 * Every ctxlayer skill is one file: `skill://<slug>/SKILL.md`. The entry is
 * built from the exact bytes `resources/read` serves (`loadPublishedSkillMarkdown`),
 * so the digest, the size and the frontmatter cannot drift from the content.
 * A skill the Agent Skills rules reject (a grandfathered slug that is not a
 * valid skill name, a description over 1024 characters) is left out of this
 * surface with a warning; `list_skills` / `get_skill` still serve it.
 *
 * Spec: https://github.com/modelcontextprotocol/ext-skills (specification/beta/skills.mdx)
 */

import type { McpServer } from '@modelcontextprotocol/server'
import {
  SKILLS_EXTENSION_ID,
  SkillsExtension,
  skillEntry,
  type Skill,
  type SkillSource
} from '@modelcontextprotocol/server/ext/skills'
import type { Env } from '../env'
import { listPublishedSkills } from '../db/queries/skills'
import { errMessage } from '../util/errors'
import { loadAllPublishedSkillMarkdown, loadPublishedSkillMarkdown } from './skill-render'
import { firstVar, type McpSurface } from './surface'

export { SKILLS_EXTENSION_ID }

/**
 * How long a host may treat a listing or an entry as current. Short, because
 * a published edit goes live at once; `private`, because the endpoint is
 * authenticated and the listing may become per-user.
 */
const CACHE_HINT = { ttlMs: 60_000, cacheScope: 'private' } as const

const SKILL_MD_URI = /^skill:\/\/([^/?#]+)\/SKILL\.md$/

export const skillMdUri = (slug: string) => `skill://${slug}/SKILL.md`

/** The slug a `skill://<slug>/SKILL.md` URI names, or undefined for any other URI. */
export function slugOfSkillUri(uri: string): string | undefined {
  const raw = SKILL_MD_URI.exec(uri)?.[1]
  if (raw === undefined) return undefined
  try {
    return decodeURIComponent(raw)
  } catch {
    return undefined
  }
}

/**
 * The entry for one skill, from its rendered SKILL.md. Undefined (with a
 * server-side warning) when the Agent Skills rules reject it.
 */
export async function skillEntryFor(slug: string, markdown: string): Promise<Skill | undefined> {
  try {
    return await skillEntry(slug, { 'SKILL.md': markdown })
  } catch (err) {
    console.warn(`[skills-ext] ${slug}: not served over the skills extension: ${errMessage(err)}`)
    return undefined
  }
}

export interface SkillSourceHooks {
  /** A host listed the skills: it implements the extension. */
  onList?: () => Promise<void>
  /** A host read a skill's SKILL.md (it is loading the skill). */
  onRead?: (info: { slug: string; uri: string; bytes: number; latencyMs: number }) => Promise<void>
}

/**
 * The catalogue the extension serves: every published, org-shared skill.
 * Read fresh on each request — there is nothing to invalidate.
 */
export function skillSource(env: Env, hooks: SkillSourceHooks = {}): SkillSource {
  const entryOf = async (slug: string) => {
    const md = await loadPublishedSkillMarkdown(env, slug)
    return md == null ? undefined : skillEntryFor(slug, md)
  }
  return {
    // One page: the library is small, and an entry is one R2 read.
    async list() {
      const [all] = await Promise.all([loadAllPublishedSkillMarkdown(env), hooks.onList?.()])
      const entries = await Promise.all(all.map((s) => skillEntryFor(s.slug, s.markdown)))
      return { skills: entries.filter((e): e is Skill => e !== undefined) }
    },
    async get(uri) {
      const slug = slugOfSkillUri(uri)
      return slug === undefined ? undefined : entryOf(slug)
    },
    async read(uri) {
      const slug = slugOfSkillUri(uri)
      if (slug === undefined) return undefined
      const t0 = Date.now()
      const md = await loadPublishedSkillMarkdown(env, slug)
      if (md == null) return undefined
      await hooks.onRead?.({
        slug,
        uri,
        bytes: new TextEncoder().encode(md).byteLength,
        latencyMs: Date.now() - t0
      })
      return { text: md, mimeType: 'text/markdown' }
    },
    // What `resources/list` shows. Metadata only (no R2 read), so a skill the
    // rules reject may be listed here while absent from `skills/list`; it
    // still reads as a plain resource.
    async listResources() {
      const rows = await listPublishedSkills(env)
      return rows.map((r) => ({
        uri: skillMdUri(r.slug),
        name: r.slug,
        title: r.title,
        description: r.description,
        mimeType: 'text/markdown'
      }))
    }
  }
}

/** Stateless lane: serve the extension on this request's server. */
export function attachSkillsExtension(
  server: McpServer,
  env: Env,
  hooks: SkillSourceHooks = {}
): void {
  new SkillsExtension({
    source: skillSource(env, hooks),
    cacheHint: CACHE_HINT,
    onWarning: (w) => console.warn(`[skills-ext] ${w.path}: ${w.message}`)
  }).attach(server)
}

/**
 * Session lane: `skill://{slug}/SKILL.md` as an ordinary resource template,
 * with no extension declared.
 */
export function registerSkillUriResource(surface: McpSurface, env: Env): void {
  const template = surface.resourceTemplate('skill://{slug}/SKILL.md', async () => {
    const rows = await listPublishedSkills(env)
    return {
      resources: rows.map((r) => ({
        uri: skillMdUri(r.slug),
        name: r.slug,
        description: r.description,
        mimeType: 'text/markdown'
      }))
    }
  })

  surface.registerResource(
    'skill-uri',
    template,
    {
      title: 'Skills (skill://)',
      description: 'Curated skills under the skill:// URI scheme.'
    },
    async (uri, variables) => {
      const slug = firstVar(variables.slug)
      if (!slug) return { contents: [{ uri: uri.toString(), text: 'missing skill slug' }] }
      const md = await loadPublishedSkillMarkdown(env, slug)
      if (md == null) {
        return { contents: [{ uri: uri.toString(), text: `skill not found: ${slug}` }] }
      }
      return { contents: [{ uri: uri.toString(), mimeType: 'text/markdown', text: md }] }
    }
  )
}
