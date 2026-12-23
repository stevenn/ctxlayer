/**
 * Artifacts in the doc search index.
 *
 * Only pages shared with the organization are indexed. A queue message names
 * the artifact and nothing else: the consumer compares the index with the
 * artifact as it is then, so sharing, a new version, a revert, unsharing and
 * deleting all send the same message, and a repeated one is harmless.
 *
 * The index runs behind the database. `rag/search.ts` therefore checks every
 * artifact hit against `searchableArtifacts` before anyone sees it.
 */

import type { Env } from '../env'
import {
  getArtifactIndexState,
  setArtifactChunkCount,
  type ArtifactIndexState
} from '../db/queries/artifacts'
import { chunkMarkdown } from '../rag/chunker'
import { embedChunks } from '../rag/embedder'
import { deleteChunks, upsertChunks } from '../rag/index'
import { readArtifactHtml } from '../storage/artifacts-r2'
import { errMessage } from '../util/errors'
import { pageText } from './page-text'

// A page may be 10 MB of inlined data. Past this it adds cost, not findability.
const MAX_INDEXED_CHARS = 200_000

/** Best-effort: a queue failure must not undo what the user just did. */
export async function queueArtifactIndexing(env: Env, artifactId: string): Promise<void> {
  try {
    await env.DOC_REINDEX_QUEUE?.send({ artifactId })
  } catch (err) {
    console.error('artifacts: could not queue indexing', { artifactId, err: errMessage(err) })
  }
}

/** Make the index match the artifact. Throws on a failure worth retrying. */
export async function syncArtifactIndex(env: Env, artifactId: string): Promise<void> {
  const state = await getArtifactIndexState(env, artifactId)
  if (!state) return
  const revisionId = state.searchable ? state.current_rev_id : null
  if (!revisionId) {
    if (state.chunk_count === 0) return
    await deleteChunks(env, artifactId, 0, state.chunk_count)
    await setArtifactChunkCount(env, artifactId, 0)
  } else {
    await indexPage(env, state, revisionId)
  }

  // Shared, unshared or updated meanwhile. That change sent its own message,
  // but it may have been handled in parallel and finished before this one.
  if (contentKey(await getArtifactIndexState(env, artifactId)) !== contentKey(state)) {
    await env.DOC_REINDEX_QUEUE?.send({ artifactId })
  }
}

async function indexPage(env: Env, state: ArtifactIndexState, revisionId: string): Promise<void> {
  const { id, title, description, chunk_count: before } = state
  const html = await readArtifactHtml(env, id, revisionId)
  // The description always goes in: a page drawn by its scripts has no text.
  const text = html ? (await pageText(html)).slice(0, MAX_INDEXED_CHARS) : ''
  const chunks = chunkMarkdown(`${description}\n\n${text}`, { title })
  const vectors = await embedChunks(env, title, chunks)
  // Raised first, so that a cleanup knows every id even if this run stops here.
  await setArtifactChunkCount(env, id, Math.max(before, chunks.length))
  await upsertChunks(env, {
    docId: id,
    kind: 'artifact',
    revisionId,
    title,
    chunks,
    vectors,
    previousChunkCount: before
  })
  await setArtifactChunkCount(env, id, chunks.length)
}

const contentKey = (s: ArtifactIndexState | null) =>
  s && JSON.stringify([s.searchable, s.current_rev_id, s.title, s.description])
