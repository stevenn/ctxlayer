/**
 * Shared semantic-search core behind both the MCP `search_docs` tool and
 * the REST `POST /api/search` endpoint, so the two never drift.
 *
 * Pipeline (both entry points):
 *   understandQuery (LLM, cached, best-effort)
 *     → multi-query dense recall (rewritten + expansions, bge query-instruction)
 *     ∪ lexical recall (hashing index, raw query)
 *     → scope-filter + rank fusion                    [retrieveCandidates]
 *     → cross-encoder rerank (bge-reranker-base)       [rerankCandidates]
 *     → rerank-score floor + top-k + matched-span snippet
 *
 * `searchDocs` is the orchestrator; `retrieveCandidates` is the hybrid
 * primitive (candidate generation only — no final slice/snippet, so the
 * reranker can slot in after it). The reranker is best-effort: on any
 * failure the result falls back to dense order, so search never errors on
 * it.
 */

import type { Env } from '../env'
import type { ChunkMetadata } from './index'
import type {
  SearchDocGroup,
  SearchInterpretation,
  SearchResponse,
  SearchScope
} from '@ctxlayer/shared'
import { headingAnchor, significantTerms } from '@ctxlayer/shared'
import type { SuggestedFilter } from '@ctxlayer/shared'
import { embedQueries } from './embedder'
import { lexicalVector } from './lexical-embed'
import { bestSnippet } from './snippet'
import { rerankCandidates, type Candidate } from './reranker'
import { isLocalRemoteBindingError } from './ai-util'
import {
  understandQuery,
  type AvailableScope,
  type QueryUnderstanding
} from './query-understanding'
import { resolveUserScope } from '../db/queries/doc-tags'
import { listDocRefs, liveDocsAmong } from '../db/queries/docs'
import { searchableArtifacts } from '../db/queries/artifacts'
import { listTeams } from '../db/queries/teams'
import { listProducts } from '../db/queries/products'
import { artifactHostUrl } from '../util/artifact-host'
import { errMessage } from '../util/errors'

export const SEARCH_K_DEFAULT = 8
export const SEARCH_K_MAX = 50

// Dense queries fed to the reranker (rewritten + expansions + raw, deduped).
const MAX_QUERIES = 4
// Candidates fed to the cross-encoder. Vectorize caps topK at 50 when
// `returnMetadata: 'all'` (which we always pass), so this is also the cap.
const RERANK_CANDIDATES = 40
const VECTORIZE_TOPK_MAX = 50
// Low prefilter on dense candidates — just keeps obvious garbage out of the
// reranker. Replaces the old blunt 0.5 floor (the reranker now does the
// real relevance gating).
const CANDIDATE_FLOOR = 0.3
// Min lexical cosine for a hashing-index match to count as a keyword hit.
// Low — lexical recall feeds the reranker, which does the real gating.
const LEXICAL_FLOOR = 0.1
// Reciprocal rank fusion constant; 60 is the customary value.
const RRF_K = 60
// Final gate on the reranker's [0,1] score. Deliberately low: on live queries
// (2026-12) relevant chunks scored from 0.046 up when the question was worded
// unlike the doc, while a query with no answer in the library topped out at
// 0.023. A stricter floor would start dropping real answers.
const RERANK_FLOOR = 0.03
// When the reranker is unavailable (dev / failure) we fall back to dense
// order and gate on cosine, preserving the pre-rerank behaviour.
const DENSE_FALLBACK_FLOOR = 0.5
const SNIPPET_MAX = 400

/** A single matching chunk, scope-filtered and ready to return. */
export interface SearchHit {
  /** The artifact id when `kind` is 'artifact'. */
  docId: string
  /** Absent for a doc. */
  kind?: 'artifact'
  chunkIdx: number
  title: string
  headings: string[]
  /** Dense cosine similarity. */
  score: number
  /** Cross-encoder relevance in [0,1]; absent on dense fallback. */
  rerankScore?: number
  snippet: string
}

export interface EffectiveScope {
  teams: string[]
  products: string[]
  includeGlobal: boolean
  /** When true, skip all metadata filtering. */
  all: boolean
}

/**
 * Resolve the requested scope against the caller's reachable set.
 *
 * Open-read stance: docs are readable by everyone (see `listDocs`), so
 * search must not HIDE docs by default — tags organize and narrow, they
 * don't gate reads. With no scope supplied (or `scope: 'all'`) the
 * filter is disabled and the whole library is searchable. An explicit
 * `{teams,products}` still NARROWS, intersected with what the caller can
 * reach so a supplied id can only restrict, never escalate.
 */
export function effectiveScope(
  scope: SearchScope | undefined,
  user: { teams: string[]; products: string[] }
): EffectiveScope {
  // No scope OR explicit "all" → open-read: search every doc.
  if (!scope || scope === 'all') {
    return { teams: [], products: [], includeGlobal: true, all: true }
  }
  const teams = (scope.teams ?? user.teams).filter((t) => user.teams.includes(t))
  const products = (scope.products ?? user.products).filter((p) => user.products.includes(p))
  return { teams, products, includeGlobal: true, all: false }
}

function passesScope(m: ChunkMetadata, scope: EffectiveScope): boolean {
  if (scope.all) return true
  if (scope.includeGlobal && m.is_global) return true
  if (m.tag_teams.some((t) => scope.teams.includes(t))) return true
  if (m.tag_products.some((p) => scope.products.includes(p))) return true
  return false
}

/** Trim, drop empties, dedupe case-insensitively, preserve order, cap. */
function dedupeQueries(queries: string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const q of queries) {
    const trimmed = q.trim()
    if (!trimmed) continue
    const key = trimmed.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(trimmed)
  }
  return out.slice(0, MAX_QUERIES)
}

interface MergedCandidate {
  metadata: ChunkMetadata
  dense: number
  lex: number
}

/** Fold a Vectorize match into the candidate map under the given modality. */
function foldMatch(
  map: Map<string, MergedCandidate>,
  m: { score: number; metadata?: unknown },
  modality: 'dense' | 'lex'
): void {
  const metadata = m.metadata as ChunkMetadata
  if (!metadata) return
  const id = `${metadata.docId}:${metadata.chunkIdx}`
  const prev = map.get(id) ?? { metadata, dense: 0, lex: 0 }
  prev.metadata = metadata
  prev[modality] = Math.max(prev[modality], m.score)
  map.set(id, prev)
}

/**
 * Order the union by reciprocal rank fusion. The two cosines are not on a
 * comparable scale (a one-word query scores ~0.1 against a chunk of 100
 * distinct words, while mediocre dense matches sit near 0.5), so sorting on
 * raw score lets dense matches fill the limit and cut every keyword-only hit
 * before the reranker sees it. Rank weighs both searches equally. A candidate
 * below a modality's floor gets no rank there; below both, it is dropped.
 */
function fuseByRank(candidates: MergedCandidate[]): MergedCandidate[] {
  const fused = new Map<MergedCandidate, number>()
  const addRanks = (modality: 'dense' | 'lex', floor: number) => {
    candidates
      .filter((c) => c[modality] >= floor)
      .sort((a, b) => b[modality] - a[modality])
      .forEach((c, i) => {
        fused.set(c, (fused.get(c) ?? 0) + 1 / (RRF_K + i + 1))
      })
  }
  addRanks('dense', CANDIDATE_FLOOR)
  addRanks('lex', LEXICAL_FLOOR)
  return [...fused].sort((a, b) => b[1] - a[1]).map(([c]) => c)
}

/**
 * Query the lexical hashing index for keyword recall. Best-effort: missing
 * binding, no lexical tokens, or a query error all yield []. The dense
 * stage is always present; this only ADDS candidates.
 */
async function lexicalMatches(
  env: Env,
  query: string | undefined,
  topK: number
): Promise<Array<{ score: number; metadata?: unknown }>> {
  const index = env.DOCS_LEXICAL_INDEX
  if (!index || !query) return []
  const v = lexicalVector(query)
  if (!v) return []
  try {
    const res = await index.query(v, { topK, returnMetadata: 'all' })
    return res.matches ?? []
  } catch (err) {
    if (!isLocalRemoteBindingError(err)) {
      console.warn('rag/search: lexical query failed (non-fatal)', {
        err: errMessage(err)
      })
    }
    return []
  }
}

/**
 * Hybrid candidate generation. Dense: embed the query set (bge
 * query-instruction) and query the dense index per vector. Lexical: hash
 * `lexicalQuery` and query the lexical index (keyword recall). Union both
 * by chunk id, scope-filter (git docs bypass), keep anything that clears
 * EITHER modality's floor, and return up to `limit` in fused-rank order. No
 * final slice/snippet here — the reranker re-scores from these.
 */
export async function retrieveCandidates(
  env: Env,
  queries: string[],
  opts: { effective: EffectiveScope; lexicalQuery?: string; limit?: number }
): Promise<Candidate[]> {
  const cleaned = queries.map((q) => q.trim()).filter(Boolean)
  if (cleaned.length === 0) return []

  const limit = opts.limit ?? RERANK_CANDIDATES
  const topK = Math.min(limit, VECTORIZE_TOPK_MAX)

  // Lexical recall depends on neither the query embedding nor the dense
  // results — kick it off now so it runs concurrently with the dense
  // stage. It never rejects (errors degrade to [] internally), so the
  // floating promise on the early-return paths below is harmless.
  const lexPromise = lexicalMatches(env, opts.lexicalQuery, topK)

  // Workers AI + Vectorize don't run under a plain `wrangler dev` (they
  // throw "needs to be run remotely"); locally there are no vectors anyway,
  // so degrade to empty results instead of a 500. Real errors propagate.
  let denseResults: Awaited<ReturnType<typeof env.DOCS_INDEX.query>>[]
  try {
    const { vectors } = await embedQueries(env, cleaned)
    if (vectors.length === 0) return []
    denseResults = await Promise.all(
      vectors.map((v) => env.DOCS_INDEX.query(v, { topK, returnMetadata: 'all' }))
    )
  } catch (err) {
    if (isLocalRemoteBindingError(err)) {
      console.warn('rag/search: AI/Vectorize unavailable in dev (run --remote or deploy)')
      return []
    }
    throw err
  }

  const lexResults = await lexPromise

  // Union dense + lexical by chunk id, keeping the best score per modality.
  const map = new Map<string, MergedCandidate>()
  for (const result of denseResults) for (const m of result.matches ?? []) foldMatch(map, m, 'dense')
  for (const m of lexResults) foldMatch(map, m, 'lex')

  const merged = [...map.values()]
  const docIds = merged.filter((c) => !isArtifact(c.metadata)).map((c) => c.metadata.docId)
  const [liveDocs, liveArtifacts] = await Promise.all([
    liveDocsAmong(env, [...new Set(docIds)]),
    liveArtifactMatches(env, merged)
  ])

  // The index can still hold a deleted doc. Git-synced docs are always
  // searchable regardless of their team/product tag (the tag organizes, it
  // doesn't gate search).
  const allowed = merged
    .filter((c) => (isArtifact(c.metadata) ? liveArtifacts.has(c) : liveDocs.has(c.metadata.docId)))
    .filter(
      (c) => liveDocs.get(c.metadata.docId) === true || passesScope(c.metadata, opts.effective)
    )

  return fuseByRank(allowed)
    .slice(0, limit)
    .map((c) => ({ metadata: c.metadata, denseScore: c.dense }))
}

const isArtifact = (m: ChunkMetadata) => m.kind === 'artifact'

/**
 * The artifact matches that may be shown. Unlike docs, artifacts are not
 * open-read, and the index runs behind: a page may have been unshared, or its
 * text replaced, since these vectors were written. So each match must belong to
 * the version now published to the organization. Hits are returned to agents
 * without a further lookup, which makes this the access check.
 */
async function liveArtifactMatches(
  env: Env,
  merged: MergedCandidate[]
): Promise<Set<MergedCandidate>> {
  const matches = merged.filter((c) => isArtifact(c.metadata))
  if (matches.length === 0 || !artifactHostUrl(env)) return new Set()
  const refs = await searchableArtifacts(env, [...new Set(matches.map((c) => c.metadata.docId))])
  return new Set(
    matches.filter((c) => refs.get(c.metadata.docId)?.current_rev_id === c.metadata.revisionId)
  )
}

/** Candidate → SearchHit, attaching the matched-span snippet. */
function toHit(c: Candidate, rerankScore: number | undefined, terms: string[]): SearchHit {
  return {
    docId: c.metadata.docId,
    ...(isArtifact(c.metadata) ? { kind: 'artifact' as const } : {}),
    chunkIdx: c.metadata.chunkIdx,
    title: c.metadata.title,
    headings: c.metadata.headings,
    score: c.denseScore,
    rerankScore,
    snippet: bestSnippet(c.metadata.text, terms, SNIPPET_MAX)
  }
}

export interface SearchDocsInput {
  query: string
  k: number
  effective: EffectiveScope
  available: AvailableScope
}

/**
 * Full retrieval chain shared by both entry points. Returns the ranked
 * hits plus the query interpretation (so the REST layer can surface the
 * real rewrite/expansions/filters).
 */
export async function searchDocs(
  env: Env,
  input: SearchDocsInput
): Promise<{ hits: SearchHit[]; interpretation: QueryUnderstanding }> {
  const u = await understandQuery(env, input.query, input.available)
  const queries = dedupeQueries([u.rewrittenQuery, ...u.expansions, input.query])
  // Lexical recall keys off the RAW user query — its literal terms are what
  // keyword matching is for (the rewrite is for dense semantic recall).
  const candidates = await retrieveCandidates(env, queries, {
    effective: input.effective,
    lexicalQuery: input.query
  })
  if (candidates.length === 0) return { hits: [], interpretation: u }

  // Rerank against the RAW query — cross-encoders handle natural language
  // better than the keyword rewrite (which is for dense recall).
  const terms = significantTerms(input.query)
  const reranked = await rerankCandidates(env, input.query, candidates, {
    k: input.k,
    floor: RERANK_FLOOR
  })

  const hits =
    reranked === null
      ? candidates
          .filter((c) => c.denseScore >= DENSE_FALLBACK_FLOOR)
          .sort((a, b) => b.denseScore - a.denseScore)
          .slice(0, input.k)
          .map((c) => toHit(c, undefined, terms))
      : reranked.map((r) => toHit(r.candidate, r.rerankScore, terms))

  return { hits, interpretation: u }
}

export interface RunSearchInput {
  query: string
  k?: number
  scope?: SearchScope
}

/**
 * REST orchestrator. Resolves the caller's scope, runs the shared
 * `searchDocs` chain, groups hits by doc, and wraps them in the
 * interpretation envelope the SPA renders.
 */
export async function runSearch(
  env: Env,
  userId: string,
  input: RunSearchInput
): Promise<SearchResponse> {
  const userScope = await resolveUserScope(env, userId)
  const effective = effectiveScope(input.scope, userScope)
  const available = await availableScopeFor(env, userScope)

  const k = input.k ?? SEARCH_K_DEFAULT
  const { hits, interpretation: u } = await searchDocs(env, {
    query: input.query,
    k,
    effective,
    available
  })
  const results = await groupByDoc(env, hits)

  const interpretation: SearchInterpretation = {
    rewrittenQuery: u.rewrittenQuery,
    expansions: u.expansions,
    suggestedFilters: buildSuggestedFilters(u.filters, available),
    llmUsed: u.llmUsed
  }
  return { results, interpretation }
}

/** Resolve the LLM's filter id guesses to {kind,id,name} chips (advisory). */
function buildSuggestedFilters(
  filters: { teams: string[]; products: string[] },
  available: AvailableScope
): SuggestedFilter[] {
  const out: SuggestedFilter[] = []
  for (const id of filters.teams) {
    const t = available.teams.find((x) => x.id === id)
    if (t) out.push({ kind: 'team', id, name: t.name })
  }
  for (const id of filters.products) {
    const p = available.products.find((x) => x.id === id)
    if (p) out.push({ kind: 'product', id, name: p.name })
  }
  return out
}

/**
 * The caller's reachable teams/products with display names, for the LLM +
 * the suggested-filter chips. Empty (no LLM scope hint) when the caller
 * belongs to nothing. Exported so the MCP `search_docs` tool builds the
 * same `available` scope the REST path does.
 */
export async function availableScopeFor(
  env: Env,
  userScope: { teams: string[]; products: string[] }
): Promise<AvailableScope> {
  if (userScope.teams.length === 0 && userScope.products.length === 0) {
    return { teams: [], products: [] }
  }
  const [teams, products] = await Promise.all([listTeams(env), listProducts(env)])
  const tset = new Set(userScope.teams)
  const pset = new Set(userScope.products)
  return {
    teams: teams.filter((t) => tset.has(t.id)).map((t) => ({ id: t.id, name: t.displayName })),
    products: products.filter((p) => pset.has(p.id)).map((p) => ({ id: p.id, name: p.displayName }))
  }
}

/**
 * Bucket flat hits into per-doc groups, resolving slug + title from D1.
 * Ordering uses `rerankScore ?? score` so the reranker's ordering carries
 * through to the section + group sort. Docs whose row is missing (deleted
 * between index and now) are dropped so we never link to a 404.
 */
async function groupByDoc(env: Env, hits: SearchHit[]): Promise<SearchDocGroup[]> {
  const rank = (h: SearchHit): number => h.rerankScore ?? h.score
  const byDoc = new Map<string, SearchHit[]>()
  for (const h of hits) {
    const arr = byDoc.get(h.docId)
    if (arr) arr.push(h)
    else byDoc.set(h.docId, [h])
  }

  const ids = [...byDoc.keys()]
  const artifactIds = new Set(hits.filter((h) => h.kind === 'artifact').map((h) => h.docId))
  // One IN-query for the slug+title link fields — not the 5-join
  // getDocById row per result doc.
  const [docRefs, artifactRefs] = await Promise.all([
    listDocRefs(
      env,
      ids.filter((id) => !artifactIds.has(id))
    ),
    searchableArtifacts(env, [...artifactIds])
  ])
  const refById = new Map([...docRefs, ...artifactRefs.values()].map((r) => [r.id, r]))

  const groups: SearchDocGroup[] = []
  ids.forEach((id) => {
    const row = refById.get(id)
    if (!row) return
    const sections = (byDoc.get(id) ?? [])
      .sort((a, b) => rank(b) - rank(a))
      .map((h) => ({
        chunkIdx: h.chunkIdx,
        headings: h.headings,
        anchor: headingAnchor(h.headings),
        snippet: h.snippet,
        score: h.score,
        rerankScore: h.rerankScore
      }))
    groups.push({
      docId: id,
      ...(artifactIds.has(id) ? { kind: 'artifact' as const } : {}),
      slug: row.slug,
      title: row.title,
      topScore: sections[0] ? (sections[0].rerankScore ?? sections[0].score) : 0,
      sections
    })
  })

  groups.sort((a, b) => b.topScore - a.topScore)
  return groups
}
