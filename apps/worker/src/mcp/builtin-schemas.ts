/**
 * Input schemas for ctxlayer's built-in MCP tools, extracted so a SINGLE
 * zod definition feeds BOTH the MCP registration (`session-do.ts` /
 * `skill-mcp.ts`) AND the `/api/tools` directory feed (converted to JSON
 * Schema for the SPA's schema viewer). One source means the schema the agent
 * is validated against can't drift from the schema humans see on /app/tools.
 *
 * Title + description still come from the shared BUILTIN_TOOLS catalogue (via
 * `builtinToolMeta`); only the *input shape* lives here — next to the handlers
 * that enforce it and the worker-side `SEARCH_K_MAX` bound. Built-ins that take
 * no arguments simply have no entry.
 */
import { z } from 'zod'
import {
  ARTIFACT_MENTIONS_MAX,
  ArtifactCommentText,
  ArtifactDataKey,
  ArtifactGrantLevel,
  ArtifactVisibility,
  SearchScope
} from '@ctxlayer/shared'
import { SEARCH_K_MAX } from '../rag/search'

/** Most page source or text that goes through a tool call, either way. */
export const ARTIFACT_INLINE_BYTES = 256 * 1024

/** "none" removes the person or team again. */
const namedLevel = z.enum([...ArtifactGrantLevel.options, 'none'])
const NAMED_LEVELS =
  '"view": open the page. "comment": also read and write comments. "edit": also publish new versions. "none": remove their access. People and teams not listed keep what they have.'

const artifactRef = z.string().min(1).describe('Its address (https://…/a/<id>), id or slug.')

// Per-tool zod raw shapes — spread into `registerTool`'s `inputSchema`.
// `satisfies` (not a wide annotation) keeps each shape's PRECISE type so the
// SDK can infer the handler's `args`; the `Record` check still guards the form.
export const BUILTIN_INPUT_SHAPES = {
  describe_upstream: {
    slug: z
      .string()
      .min(1)
      .describe('Upstream slug to describe, as shown by list_upstreams (e.g. "up-ado").'),
    family: z
      .string()
      .optional()
      .describe('Narrow to one family prefix (e.g. "wit", "repo"). Omit for all families.'),
    query: z
      .string()
      .optional()
      .describe('Narrow to tools whose native name or summary matches this text.')
  },
  get_doc: {
    id: z.string().min(1).describe('Document id or slug to fetch.')
  },
  search_docs: {
    query: z.string().min(1).describe('Natural-language search query.'),
    k: z
      .number()
      .int()
      .min(1)
      .max(SEARCH_K_MAX)
      .optional()
      .describe(`Number of results to return (1–${SEARCH_K_MAX}, default 8).`),
    // Same `SearchScope` the REST /api/search contract uses.
    scope: SearchScope.optional().describe(
      'Optional { teams, products } to narrow to docs carrying those tags (intersected with your reachable set). Omit (or "all") for open-read across all docs.'
    )
  },
  get_skill: {
    slug: z.string().min(1).describe('Skill slug to fetch, as listed by list_skills.'),
    draft: z
      .boolean()
      .optional()
      .describe(
        'Set true to fetch YOUR OWN unpublished working copy of a published skill (to test edits before publishing them). Ignored for skills you do not own. A skill of yours that is not published yet is always served as its working copy.'
      )
  },
  active_users: {
    window: z
      .string()
      .regex(/^\d+[hd]$/)
      .optional()
      .describe(
        'Look-back window as `<n>h` or `<n>d` (e.g. "24h", "7d"). Default "24h"; clamped to [1h, 30d] (raw usage-event retention).'
      )
  },
  poll_task: {
    job_id: z
      .string()
      .min(1)
      .describe('The job id returned by an async tool submit (or by list_tasks).')
  },
  draft_skill: {
    upstreams: z
      .array(z.string())
      .min(1)
      .describe(
        'Upstream slugs to draft against (e.g. ["up-ado","up-driver"]), from list_upstreams.'
      ),
    intent: z
      .string()
      .optional()
      .describe('What the skill should help with. Omit to let the model propose one.'),
    tool: z.string().optional().describe('Optional native tool name to focus the skill on.')
  },
  publish_artifact: {
    artifact: artifactRef
      .optional()
      .describe(
        'Pass to publish a NEW VERSION of an artifact the user owns or can edit: its address (https://…/a/<id>), id or slug. The address stays the same. Omit for a new artifact.'
      ),
    title: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .optional()
      .describe('Page title. Required for a new artifact; on a new version, omit to keep it.'),
    description: z
      .string()
      .trim()
      .min(1)
      .max(500)
      .optional()
      .describe(
        'What the page shows, in one or two sentences, so colleagues can find it. Required for a new artifact; on a new version, omit to keep it.'
      ),
    tags: z
      .array(z.string())
      .optional()
      .describe('Free-form tags. Replaces the current tags; omit to keep them.'),
    html: z
      .string()
      .optional()
      .describe(
        'The complete page, up to 256 KB. ONLY when you have no shell, or when the upload was blocked. Otherwise omit it: you get an upload command that sends the file as it is.'
      )
  },
  share_artifact: {
    artifact: artifactRef,
    visibility: ArtifactVisibility.optional().describe(
      '"org": everyone signed in to this organization can view it. "private": ends that; people and teams it is shared with by name keep their access. Omit to leave it as it is.'
    ),
    people: z
      .array(z.object({ person: z.string().trim().min(1), level: namedLevel }))
      .max(50)
      .optional()
      .describe(`Colleagues to share with, by full name or email address. ${NAMED_LEVELS}`),
    teams: z
      .array(z.object({ team: z.string().trim().min(1), level: namedLevel }))
      .max(50)
      .optional()
      .describe(`Teams to share with, by slug or name. ${NAMED_LEVELS}`)
  },
  list_artifacts: {
    query: z
      .string()
      .optional()
      .describe('Words that must all appear in the title, description, owner or tags.'),
    mine: z.boolean().optional().describe('Only the artifacts this user owns.'),
    limit: z.number().int().min(1).max(100).optional().describe('Default 20.')
  },
  get_artifact: {
    artifact: artifactRef,
    format: z
      .enum(['text', 'html', 'download_url'])
      .optional()
      .describe(
        '"text" (default) to read it, "html" for the source, "download_url" for a one-minute link to fetch the source with a shell before editing it.'
      )
  },
  list_artifact_comments: {
    artifact: artifactRef,
    include_resolved: z.boolean().optional().describe('Also return resolved threads.'),
    limit: z.number().int().min(1).max(100).optional().describe('Most threads. Default 20.')
  },
  comment_on_artifact: {
    artifact: artifactRef,
    text: ArtifactCommentText.describe('The comment, as plain text. Markdown is not rendered.'),
    mentions: z
      .array(z.string().trim().min(1))
      .max(ARTIFACT_MENTIONS_MAX)
      .optional()
      .describe(
        'Colleagues to mention, by full name or email address. Only people the user asked to mention: someone who cannot open the page yet gets comment access to it. The text must have "@" and the full name of each, e.g. "@Ann Peeters".'
      ),
    thread: z
      .string()
      .min(1)
      .optional()
      .describe(
        'To reply: the `thread` from list_artifact_comments. A reply reopens a resolved thread. Omit to start a new thread.'
      )
  },
  read_artifact_data: {
    artifact: artifactRef,
    key_prefix: z.string().optional().describe('Only entries whose key starts with this.')
  },
  write_artifact_data: {
    artifact: artifactRef,
    changes: z
      .array(
        z.object({
          key: ArtifactDataKey.describe(
            'Use the keys the page uses: see read_artifact_data, or its script.'
          ),
          value: z
            .unknown()
            .optional()
            .describe('Any JSON value, up to 4 KB. Replaces the old one.'),
          remove: z.boolean().optional().describe('true removes the entry. Then omit `value`.'),
          personal: z
            .boolean()
            .optional()
            .describe(
              "true for this user's own entry, such as their vote. Default: the shared entry."
            )
        })
      )
      .min(1)
      .max(50)
  },
  save_draft_skill: {
    title: z.string().min(1).max(200).describe('Human display label for the skill (40-100 chars).'),
    description: z.string().min(1).max(500).describe('One-line "when to use" trigger.'),
    body: z.string().min(1).describe('The skill body as markdown.'),
    skillId: z
      .string()
      .optional()
      .describe(
        'To REVISE an existing skill of yours instead of creating a new one, pass its id (from an earlier save_draft_skill result) — it writes a new version of that skill. Also happens automatically when `slug` matches one of your own skills. On a PUBLISHED skill the new version is saved as an unpublished change: the org keeps the published copy until it is published from /app/skills.'
      ),
    slug: z
      .string()
      .optional()
      .describe(
        'Optional sk-<lowercase-hyphen> slug; derived from the title if omitted. If it matches one of your own skills, this UPDATES that skill (new version) rather than creating a duplicate.'
      ),
    triggerText: z
      .string()
      .max(500)
      .optional()
      .describe('Optional extra "when X" hints, appended before the body.'),
    upstreams: z
      .array(z.string())
      .optional()
      .describe(
        'The upstream slugs this skill was drafted against (e.g. ["up-ado","up-driver"]), from the `draft_skill` tool / `/draft-skill` prompt. Recorded so a reader can be warned when they cannot reach one.'
      )
  }
} satisfies Record<string, z.ZodRawShape>

/**
 * The JSON Schema for a built-in's input (for the directory feed / SPA), or
 * `undefined` when the tool takes no arguments. Derived from the same zod
 * shape the MCP server registers, so the two can never disagree.
 */
export function builtinInputJsonSchema(name: string): Record<string, unknown> | undefined {
  const shape = (BUILTIN_INPUT_SHAPES as Record<string, z.ZodRawShape>)[name]
  if (!shape) return undefined
  return z.toJSONSchema(z.object(shape)) as Record<string, unknown>
}
