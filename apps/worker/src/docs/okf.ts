/**
 * OKF (Open Knowledge Format) serialisation: turn a doc's current rail state
 * back into a `---`-fenced markdown file, and re-attach frontmatter on git
 * write-back. The inverse of the import-side parse in `git/sync.ts` +
 * `ImportDocModal`. Frontmatter shaping lives in `@ctxlayer/shared`; this
 * module is the worker glue that reads the doc's columns, tags, and body.
 *
 * Spec: https://github.com/GoogleCloudPlatform/knowledge-catalog/blob/main/okf/SPEC.md
 * Reference: docs/plan/M-okf.md
 */

import type { Env } from '../env'
import {
  DOC_LIMITS,
  InvalidFrontmatterError,
  clampTags,
  clampText,
  emitFrontmatter,
  fenceFrontmatter,
  parseFrontmatter,
  splitFrontmatter,
  type OkfKnownFields
} from '@ctxlayer/shared'
import { getDocForOkfExport, type DocOkfExportRow } from '../db/queries/docs'
import { listTagsForDoc } from '../db/queries/doc-tags'
import { readSnapshot, readSourceMarkdown } from '../storage/docs-r2'
import { renderBlocksToMarkdown } from '../rag/markdown'
import { rewriteDocLinkHrefs } from './link-rewrite'
import { importedTitle, projectOkfFields } from './okf-import'

interface BlockOpts {
  /** Synthesise OKF `type` from `kind` when the doc has no explicit type. */
  synthesizeType: boolean
  /** Emit `timestamp: <updated_at>`. Off for write-back to avoid diff churn. */
  includeTimestamp: boolean
  /** The block to overlay. Defaults to the one stored at import. */
  raw?: string | null
  /** The title the file has without a `title` key; no key is added for it. */
  impliedTitle?: string
}

/**
 * Build the frontmatter block from the doc's rail state. A managed key (type,
 * title, description, resource, tags) overlays the preserved raw block only
 * when the rail differs from what that block imports as. An untouched key
 * keeps its original text, because the rail holds less than YAML can: it
 * clamps long values and shows nested ones as empty. Unknown producer keys
 * always ride through. An empty `type` never strips the producer's.
 */
export function okfFrontmatterBlock(row: DocOkfExportRow, tags: string[], opts: BlockOpts): string {
  const raw = opts.raw === undefined ? row.okf_frontmatter : opts.raw
  const { known } = parseFrontmatter(fenceFrontmatter(raw ?? ''))
  const was = projectOkfFields(known)

  const fields: OkfKnownFields = {}
  const oldTitle = known.title?.trim()
    ? clampText(known.title.trim(), DOC_LIMITS.title)
    : opts.impliedTitle
  if (row.title !== oldTitle) fields.title = row.title
  if ((row.description || null) !== was.description) fields.description = row.description
  if ((row.resource || null) !== was.resource) fields.resource = row.resource
  const newTags = mergeTags(known.tags ?? [], was.tags, tags)
  if (newTags) fields.tags = newTags
  if (row.doc_type) {
    if (row.doc_type !== was.docType) fields.type = row.doc_type
  }
  // OKF requires `type`. When the doc has no explicit one, synthesise a
  // neutral concept label. `type` is now the single concept field (the old
  // `kind` enum is no longer surfaced), so the default is a plain 'Document'.
  else if (opts.synthesizeType) fields.type = 'Document'
  if (opts.includeTimestamp) fields.timestamp = new Date(row.updated_at * 1000).toISOString()
  return emitFrontmatter(fields, raw)
}

/**
 * Apply the rail's tag additions and removals to the file's own list, so tags
 * past the import cap survive. Null when the rail changed nothing.
 */
function mergeTags(inFile: string[], imported: string[], rail: string[]): string[] | null {
  const added = rail.filter((t) => !imported.includes(t))
  const removed = new Set(imported.filter((t) => !rail.includes(t)))
  if (added.length === 0 && removed.size === 0) return null
  const kept = inFile.filter((t) => !clampTags([t]).some((c) => removed.has(c)))
  return [...kept, ...added]
}

/**
 * The block for a download. A file whose YAML can't be read still exports,
 * with its block as it came, rather than failing the whole bundle.
 */
export function okfExportBlock(row: DocOkfExportRow, tags: string[]): string {
  try {
    return okfFrontmatterBlock(row, tags, { synthesizeType: true, includeTimestamp: true })
  } catch (err) {
    if (err instanceof InvalidFrontmatterError && row.okf_frontmatter !== null) {
      return fenceFrontmatter(row.okf_frontmatter)
    }
    throw err
  }
}

/**
 * The doc's markdown body. A clean git doc exports its exact imported
 * source.md (frontmatter stripped) — lossless. Anything else (edited git
 * doc, authored doc) renders from the current BlockNote snapshot, which is
 * the lossy-but-current state.
 */
export async function okfBody(env: Env, row: DocOkfExportRow): Promise<string> {
  const clean = row.git_sync_state === null || row.git_sync_state === 'clean'
  if (row.git_source_id && clean) {
    const src = await readSourceMarkdown(env, row.id)
    if (src !== null) return splitFrontmatter(src).body.replace(/^\s+/, '')
  }
  const snap = await readSnapshot(env, row.id)
  if (snap) return renderBlocksToMarkdown(snap.blocks)
  // No snapshot yet — fall back to source.md (a freshly-imported bundle doc
  // whose blocks haven't been materialised in the editor yet).
  const src = await readSourceMarkdown(env, row.id)
  return src !== null ? splitFrontmatter(src).body.replace(/^\s+/, '') : ''
}

/** Compose a full OKF markdown export for download, or null if the doc is gone. */
export async function composeOkfExport(
  env: Env,
  docId: string
): Promise<{ markdown: string; filename: string } | null> {
  const row = await getDocForOkfExport(env, docId)
  if (!row) return null
  const tags = (await listTagsForDoc(env, docId)).tags
  const block = okfExportBlock(row, tags)
  const body = await okfBody(env, row)
  // Re-point doc links at their target's current OKF path (move-consistency).
  const linked = await rewriteDocLinkHrefs(env, body)
  return { markdown: block + linked.replace(/^\n+/, ''), filename: `${row.slug}.md` }
}

/**
 * Re-attach frontmatter to an edited body before git write-back, so a PR
 * keeps/refreshes the OKF block instead of dropping it. Only docs that were
 * imported WITH frontmatter (okf_frontmatter not null) get a block — a
 * previously-plain repo file stays plain. No timestamp (avoids churn) and no
 * type synthesis (preserve the producer's type via the raw block).
 *
 * `source` is the synced repo file. Its block is the base, not the stored
 * column, which does not move when an earlier PR changed the file. Throws
 * `InvalidFrontmatterError` when a rail edit can't be written into it.
 */
export async function okfReattachForWriteBack(
  env: Env,
  docId: string,
  body: string,
  source: { text: string; path: string }
): Promise<string> {
  const row = await getDocForOkfExport(env, docId)
  if (!row || row.okf_frontmatter === null) return body
  const tags = (await listTagsForDoc(env, docId)).tags
  const block = okfFrontmatterBlock(row, tags, {
    synthesizeType: false,
    includeTimestamp: false,
    raw: splitFrontmatter(source.text).raw ?? row.okf_frontmatter,
    impliedTitle: importedTitle(source.text, source.path)
  })
  return block ? block + body : body
}
