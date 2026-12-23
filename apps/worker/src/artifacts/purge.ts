/**
 * Permanently removes artifacts that were deleted a while ago (nightly).
 *
 * Deleting hides a page at once and keeps it for a grace period, so that an
 * operator can still recover one deleted by mistake. The row goes last: it is
 * what lists the artifact here, so a run that fails halfway is picked up again.
 */

import type { Env } from '../env'
import { listDeletedArtifactIds, purgeArtifactRow } from '../db/queries/artifacts'
import type { JobRunOutcome } from '../ops/job-runs'
import { deleteArtifactFiles } from '../storage/artifacts-r2'
import { errMessage } from '../util/errors'
import { syncArtifactIndex } from './search-index'

export const ARTIFACT_GRACE_DAYS = 30

// Keeps one run well inside the Worker's subrequest limit. The rest waits a night.
const PER_RUN = 100

export async function purgeDeletedArtifacts(env: Env, nowSeconds: number): Promise<JobRunOutcome> {
  const deletedBefore = nowSeconds - ARTIFACT_GRACE_DAYS * 24 * 60 * 60
  const ids = await listDeletedArtifactIds(env, deletedBefore, PER_RUN)
  let failed = 0
  for (const id of ids) {
    try {
      // Normally done when it was deleted. Without the row nothing would know
      // which vectors are left.
      await syncArtifactIndex(env, id)
      await deleteArtifactFiles(env, id)
      await purgeArtifactRow(env, id, deletedBefore)
    } catch (err) {
      failed++
      console.error('artifacts: purge failed; will retry', { id, err: errMessage(err) })
    }
  }
  return {
    status: failed > 0 ? 'partial' : 'ok',
    summary: { removed: ids.length - failed, failed },
    ...(failed > 0 ? { error: `${failed} artifact(s) could not be removed; see the logs` } : {})
  }
}
