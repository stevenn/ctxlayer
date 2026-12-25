/**
 * Deleting a doc, and taking its text out of the search index.
 *
 * The doc is hidden at once: search checks every hit against the database.
 * Its vectors go through the reindex queue, where a message about a deleted
 * doc means "clear it". A message that got lost is caught up nightly.
 */

import type { Env } from '../env'
import {
  clearDocIndexedState,
  getDeletedDocChunkCount,
  listDeletedDocsInIndex,
  softDeleteDoc
} from '../db/queries/docs'
import type { JobRunOutcome } from '../ops/job-runs'
import { deleteChunks } from '../rag/index'
import { errMessage } from '../util/errors'

const cleanupMessage = (docId: string) => ({ docId, revisionId: 'deleted' })

// The rest waits a night.
const PER_RUN = 1000

export async function deleteDoc(env: Env, docId: string): Promise<void> {
  await softDeleteDoc(env, docId)
  try {
    await env.DOC_REINDEX_QUEUE?.send(cleanupMessage(docId))
  } catch (err) {
    // Must not undo the delete; the nightly run picks it up.
    console.error('docs: could not queue index cleanup', { docId, err: errMessage(err) })
  }
}

/**
 * Remove a deleted doc's vectors. Does nothing for a doc that still exists.
 * `atLeast` is for a caller that just wrote that many. Throws on a failure
 * worth retrying.
 */
export async function clearDeletedDocIndex(env: Env, docId: string, atLeast = 0): Promise<void> {
  const known = await getDeletedDocChunkCount(env, docId)
  if (known === null) return
  const count = Math.max(known, atLeast)
  if (count === 0) return
  await deleteChunks(env, docId, 0, count)
  await clearDocIndexedState(env, docId)
}

/** Nightly: queue every deleted doc that still has vectors. */
export async function queueDeletedDocCleanup(env: Env): Promise<JobRunOutcome> {
  const ids = await listDeletedDocsInIndex(env, PER_RUN)
  // Queues take 100 messages per call.
  for (let i = 0; i < ids.length; i += 100) {
    await env.DOC_REINDEX_QUEUE.sendBatch(
      ids.slice(i, i + 100).map((id) => ({ body: cleanupMessage(id) }))
    )
  }
  return { summary: { queued: ids.length } }
}
