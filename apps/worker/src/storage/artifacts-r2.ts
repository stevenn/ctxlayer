/**
 * R2 storage for artifact HTML. One immutable object per version, stored
 * verbatim. No snapshot object: `artifacts.current_rev_id` is the pointer.
 * (`revision-store.ts` is typed to BlockNote JSON, hence a separate module.)
 */

import type { Env } from '../env'

const key = (artifactId: string, revisionId: string) =>
  `artifacts/${artifactId}/revisions/${revisionId}.html`

export async function putArtifactHtml(
  env: Env,
  artifactId: string,
  revisionId: string,
  bytes: Uint8Array
): Promise<void> {
  await env.DOCS_BUCKET.put(key(artifactId, revisionId), bytes, {
    httpMetadata: { contentType: 'text/html; charset=utf-8' }
  })
}

export async function readArtifactHtml(
  env: Env,
  artifactId: string,
  revisionId: string
): Promise<Uint8Array | null> {
  const obj = await env.DOCS_BUCKET.get(key(artifactId, revisionId))
  return obj ? new Uint8Array(await obj.arrayBuffer()) : null
}
