/**
 * R2 storage for artifact HTML. One immutable object per version, stored
 * verbatim. No snapshot object: `artifacts.current_rev_id` is the pointer.
 * (`revision-store.ts` is typed to BlockNote JSON, hence a separate module.)
 */

import type { Env } from '../env'

const folder = (artifactId: string) => `artifacts/${artifactId}/`
const key = (artifactId: string, revisionId: string) =>
  `${folder(artifactId)}revisions/${revisionId}.html`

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

/** Every version, including one whose upload was never recorded as stored. */
export async function deleteArtifactFiles(env: Env, artifactId: string): Promise<void> {
  if (!artifactId) throw new Error('deleteArtifactFiles: no artifact id')
  for (;;) {
    // From the start each time: the previous page of keys is gone by then.
    const page = await env.DOCS_BUCKET.list({ prefix: folder(artifactId) })
    if (page.objects.length === 0) return
    await env.DOCS_BUCKET.delete(page.objects.map((o) => o.key))
    if (!page.truncated) return
  }
}
