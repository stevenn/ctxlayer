/**
 * Project parsed OKF frontmatter onto a doc — the import-side inverse of
 * okf.ts. Shared by git sync and bundle import. Well-known scalar fields + the
 * preserved raw block land via one patch (clamped to DOC_LIMITS); `tags` become
 * additive free-form tags. A plain (no-frontmatter) file clears the OKF columns
 * and leaves okf_frontmatter null so write-back/export stay frontmatter-free.
 *
 * The projection is exported because okf.ts needs it to tell an edited field
 * from one that still holds what the file said.
 */

import {
  DOC_LIMITS,
  type OkfKnownFields,
  clampTags,
  clampText,
  parseFrontmatter
} from '@ctxlayer/shared'
import type { Env } from '../env'
import { patchDoc } from '../db/queries/docs'
import { addDocTags } from '../db/queries/doc-tags'

/** What the well-known fields become on the doc: clamped, empty → null. */
export function projectOkfFields(known: OkfKnownFields): {
  docType: string | null
  description: string | null
  resource: string | null
  tags: string[]
} {
  return {
    docType: known.type ? clampText(known.type, DOC_LIMITS.type) : null,
    description: known.description ? clampText(known.description, DOC_LIMITS.description) : null,
    resource: known.resource ? clampText(known.resource, DOC_LIMITS.resource) : null,
    tags: clampTags(known.tags ?? [])
  }
}

export async function applyOkfMetadata(
  env: Env,
  docId: string,
  known: OkfKnownFields,
  raw: string | null
): Promise<void> {
  const { tags, ...fields } = projectOkfFields(known)
  await patchDoc(env, docId, {
    ...fields,
    okfFrontmatter: raw && raw.length <= DOC_LIMITS.frontmatter ? raw : null
  })
  if (tags.length) await addDocTags(env, docId, tags)
}

/** The title a repo file imports with: frontmatter, else first H1, else filename. */
export function importedTitle(text: string, path: string): string {
  const { known, body } = parseFrontmatter(text)
  return clampText(known.title?.trim() || deriveTitle(body, path), DOC_LIMITS.title)
}

/** Title from the first H1, else the filename sans markdown extension. */
function deriveTitle(markdown: string, path: string): string {
  const h1 = markdown.match(/^#\s+(.+)$/m)?.[1]?.trim()
  if (h1) return h1
  const base = path.split('/').pop() ?? path
  return base.replace(/\.(md|mdown|markdown|mkd)$/i, '') || path
}
