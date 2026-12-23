/**
 * Publishing, shared by the `publish_artifact` tool and the upload route. This
 * is the only way a page gets in: no REST route adds one.
 */

import { artifactPath, type DocTags } from '@ctxlayer/shared'
import { audit } from '../audit/log'
import {
  createArtifact,
  deleteUnstoredArtifact,
  replaceArtifactTags,
  type ArtifactHead
} from '../db/queries/artifacts'
import type { Env } from '../env'
import { spaUrl } from '../util/spa-url'
import { queueArtifactIndexing } from './search-index'
import { storeArtifactRevision } from './store-revision'

/** An artifact's permanent address, absolute. */
export const artifactUrl = (env: Env, id: string) => spaUrl(env, artifactPath(id))

/**
 * Goes with every result that hands an agent the address. Clients often hide
 * tool results, so the user sees it only if the agent repeats it.
 */
export const SHOW_URL_NOTE =
  'Show the user `url` in your reply: in full, on its own line. They may not see this result.'

export interface ArtifactDetails {
  title: string
  description: string
  tags?: DocTags
}

/** A private artifact without a page. Not listed or readable until one lands. */
export async function reserveArtifact(
  env: Env,
  userId: string,
  { title, description, tags }: ArtifactDetails
): Promise<string> {
  const id = await createArtifact(env, { title, description, createdBy: userId })
  if (tags) await replaceArtifactTags(env, id, tags)
  return id
}

/** Store the next version of an artifact, live at once, and audit it. */
export async function publishVersion(
  env: Env,
  artifact: Pick<ArtifactHead, 'id' | 'current_rev_id'>,
  version: { userId: string; bytes: Uint8Array; revisionId?: string }
): Promise<string> {
  const { userId, bytes } = version
  const revisionId = await storeArtifactRevision(env, {
    artifactId: artifact.id,
    authorId: userId,
    bytes,
    revisionId: version.revisionId
  })
  await queueArtifactIndexing(env, artifact.id)
  await audit(env, {
    actorId: userId,
    action: artifact.current_rev_id === null ? 'artifact.create' : 'artifact.new_version',
    target: artifact.id,
    meta: { revisionId, byteSize: bytes.byteLength, via: 'agent' }
  })
  return revisionId
}

/** Create a private artifact with its first page; nothing remains if that fails. */
export async function publishNewArtifact(
  env: Env,
  userId: string,
  details: ArtifactDetails,
  bytes: Uint8Array
): Promise<string> {
  const id = await reserveArtifact(env, userId, details)
  try {
    await publishVersion(env, { id, current_rev_id: null }, { userId, bytes })
  } catch (err) {
    await deleteUnstoredArtifact(env, id).catch(() => {})
    throw err
  }
  return id
}
