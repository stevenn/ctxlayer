/**
 * YAML-frontmatter (de)serialiser for OKF (Open Knowledge Format) interop,
 * built on the `yaml` package's Document API. The round-trip contract is
 * *preservation*: only the well-known keys are interpreted; every other key
 * (and its comments + ordering) is carried through verbatim, because OKF
 * requires consumers to preserve unknown keys.
 *
 * We use a real YAML parser (not a hand-rolled subset) so block scalars,
 * comments, quoted/escaped strings, flow vs. block lists, and a bare scalar
 * `tags:` value all parse correctly. `splitFrontmatter` still owns the
 * `---`-fence delimiting (that's a frontmatter convention, not YAML).
 *
 * Spec: https://github.com/GoogleCloudPlatform/knowledge-catalog/blob/main/okf/SPEC.md
 * Reference: docs/plan/M-okf.md
 *
 * Used by both the worker (git sync import, export, write-back, reindex) and
 * the SPA import modal, so it lives in the shared package.
 */

import { Document, isMap, parse, parseDocument } from 'yaml'

/** The OKF-recommended fields ctxlayer projects onto the doc rail. */
export interface OkfKnownFields {
  title?: string | null
  type?: string | null
  description?: string | null
  resource?: string | null
  tags?: string[]
  timestamp?: string | null
}

export interface ParsedFrontmatter {
  /** Raw YAML block between the `---` fences (no fences), or null if absent. */
  raw: string | null
  /** The markdown body with the frontmatter block removed. */
  body: string
  /** Best-effort parse of the well-known fields. */
  known: OkfKnownFields
}

// Canonical emit order. Also the set of keys we "manage" (a key present in the
// fields object is set/cleared; a key absent is left untouched in the raw).
const KNOWN_ORDER = ['type', 'title', 'description', 'resource', 'tags', 'timestamp'] as const

// Leading frontmatter fence: `---`, the block, closing `---`. (A leading BOM
// is stripped before this runs.)
const FENCE = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/

/** Split a document into its frontmatter block (raw, no fences) and body. */
export function splitFrontmatter(text: string): { raw: string | null; body: string } {
  // Tolerate a leading UTF-8 BOM (common on Windows-authored files).
  const s = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
  const m = FENCE.exec(s)
  if (!m) return { raw: null, body: text }
  // Drop the blank line(s) separating the closing fence from the body.
  return { raw: m[1] ?? '', body: s.slice(m[0].length).replace(/^\n+/, '') }
}

/**
 * Semantic equality of two frontmatter blocks (raw YAML, no fences):
 * true when they parse to the same data, regardless of quoting style,
 * flow-vs-block lists, key order, comments, or spacing. The write-back
 * no-op check uses this so a style-only re-emit (`emitFrontmatter`
 * replaces managed nodes via `doc.set`, normalising their style) does
 * not open a pure-churn PR. Both-null (no frontmatter on either side)
 * is equal; null-vs-block is not; two UNPARSEABLE blocks fall back to
 * trimmed textual equality — malformed YAML carries no semantics to
 * compare, so only byte-identical junk counts as unchanged.
 */
export function frontmatterSemanticallyEqual(a: string | null, b: string | null): boolean {
  if (a === null || b === null) return a === b
  let pa: unknown
  let pb: unknown
  let aOk = true
  let bOk = true
  try {
    pa = parse(a)
  } catch {
    aOk = false
  }
  try {
    pb = parse(b)
  } catch {
    bOk = false
  }
  if (!aOk || !bOk) return !aOk && !bOk && a.trim() === b.trim()
  return deepEqual(pa, pb)
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((v, i) => deepEqual(v, b[i]))
  }
  if (a !== null && b !== null && typeof a === 'object' && typeof b === 'object') {
    const ka = Object.keys(a as Record<string, unknown>)
    const kb = Object.keys(b as Record<string, unknown>)
    if (ka.length !== kb.length) return false
    return ka.every((k) =>
      deepEqual((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k])
    )
  }
  return false
}

/** Split + parse the well-known fields out of a document's frontmatter. */
export function parseFrontmatter(text: string): ParsedFrontmatter {
  const { raw, body } = splitFrontmatter(text)
  if (raw === null) return { raw: null, body, known: {} }
  let parsed: unknown
  try {
    parsed = parse(raw)
  } catch {
    // Malformed YAML — don't crash the import; just surface no known fields.
    parsed = null
  }
  return { raw, body, known: extractKnown(parsed) }
}

function extractKnown(obj: unknown): OkfKnownFields {
  const known: OkfKnownFields = {}
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return known
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    const key = k.toLowerCase()
    if (key === 'tags') {
      known.tags = toStringList(v)
      continue
    }
    const s = scalar(v)
    if (s === undefined) continue
    if (key === 'title') known.title = s
    else if (key === 'type') known.type = s
    else if (key === 'description') known.description = s
    else if (key === 'resource') known.resource = s
    else if (key === 'timestamp') known.timestamp = s
  }
  return known
}

/** A scalar known-field value as a string; undefined for null / nested shapes. */
function scalar(v: unknown): string | undefined {
  if (v == null || typeof v === 'object') return undefined
  return String(v)
}

/** Coerce a `tags` value to a string list: a YAML list, or a bare scalar → [scalar]. */
function toStringList(v: unknown): string[] {
  if (Array.isArray(v)) {
    return v
      .filter((x) => x != null && typeof x !== 'object')
      .map((x) => String(x).trim())
      .filter(Boolean)
  }
  if (v == null || typeof v === 'object') return []
  const s = String(v).trim()
  return s ? [s] : []
}

/** The stored block is not a YAML mapping, so no field in it can be changed. */
export class InvalidFrontmatterError extends Error {
  constructor() {
    super('frontmatter_invalid')
  }
}

/** Wrap a raw YAML block in its `---` fences, untouched. */
export function fenceFrontmatter(raw: string): string {
  return `---\n${raw}\n---\n\n`
}

/**
 * Emit a `---`-fenced frontmatter block. Keys *present* in `fields` (even when
 * null) are "managed": set from the field value, or deleted when null/empty.
 * Keys absent from `fields` are left untouched in `rawPreserve` and carried
 * through verbatim, comments and ordering intact. Returns `''` when the
 * resulting mapping is empty. Throws `InvalidFrontmatterError` when a field
 * must change in a block that is not a readable mapping.
 */
export function emitFrontmatter(fields: OkfKnownFields, rawPreserve?: string | null): string {
  const hasRaw = !!rawPreserve && rawPreserve.trim() !== ''
  // Nothing to change: hand the block back byte for byte, not re-serialised.
  if (hasRaw && !KNOWN_ORDER.some((key) => key in fields)) return fenceFrontmatter(rawPreserve)
  const doc = hasRaw ? parseDocument(rawPreserve) : new Document({})
  // Overlaying a block we can't read would throw it away.
  if (doc.errors.length > 0 || (doc.contents !== null && !isMap(doc.contents))) {
    throw new InvalidFrontmatterError()
  }
  if (!isMap(doc.contents)) doc.contents = doc.createNode({})
  const root = doc.contents
  if (!isMap(root)) return ''

  for (const field of KNOWN_ORDER) {
    if (!(field in fields)) continue
    // Keys are read case-insensitively, so write to the one that is there.
    const key = root.has(field)
      ? field
      : (root.items
          .map((item) => String(item.key))
          .find((name) => name.toLowerCase() === field) ?? field)
    if (field === 'tags') {
      const tags = (fields.tags ?? []).map((t) => t.trim()).filter(Boolean)
      if (tags.length === 0) doc.delete(key)
      else doc.set(key, tags)
      continue
    }
    const value = fields[field]
    const s = value == null ? '' : String(value).replace(/[\r\n]+/g, ' ').trim()
    if (s === '') doc.delete(key)
    else doc.set(key, s)
  }

  if (root.items.length === 0) return ''
  // lineWidth: 0 disables line-wrapping so URLs / long values aren't folded.
  return fenceFrontmatter(
    doc.toString({ lineWidth: 0, flowCollectionPadding: false }).replace(/\n+$/, '')
  )
}
