/**
 * Store one version of an artifact and make it the served one.
 *
 * Order matters: the row goes in first with `stored_at` NULL, then the R2
 * object, then one batch marks the row stored and moves `current_rev_id`. A
 * crash in between leaves an unstored row, which nothing lists or serves.
 */

import type { Env } from '../env'
import { sha256Hex } from '../crypto/hash'
import {
  commitArtifactRevision,
  deletePendingArtifactRevision,
  insertPendingArtifactRevision
} from '../db/queries/artifacts'
import { newId } from '../db/queries/util'
import { putArtifactHtml } from '../storage/artifacts-r2'

export async function storeArtifactRevision(
  env: Env,
  input: { artifactId: string; authorId: string; bytes: Uint8Array; revisionId?: string }
): Promise<string> {
  const revisionId = input.revisionId ?? newId()
  await insertPendingArtifactRevision(env, {
    id: revisionId,
    artifactId: input.artifactId,
    authorId: input.authorId,
    byteSize: input.bytes.byteLength,
    contentHash: await sha256Hex(input.bytes)
  })
  try {
    await putArtifactHtml(env, input.artifactId, revisionId, input.bytes)
  } catch (err) {
    await deletePendingArtifactRevision(env, revisionId).catch(() => {})
    throw err
  }
  await commitArtifactRevision(env, input.artifactId, revisionId)
  return revisionId
}
