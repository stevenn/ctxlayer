import {
  ArtifactDetail,
  ArtifactRevisionSummary,
  ArtifactSummary,
  ArtifactViewUrl,
  UpdateArtifactRequest
} from '@ctxlayer/shared'
import { z } from 'zod'
import { request } from './core'

const ArtifactList = z.array(ArtifactSummary)
const RevisionList = z.array(ArtifactRevisionSummary)
const RevisionResult = z.object({ revisionId: z.string() })

const path = (id: string, rest = '') => `/api/artifacts/${encodeURIComponent(id)}${rest}`

export function fetchArtifacts(signal?: AbortSignal): Promise<ArtifactSummary[]> {
  return request('/api/artifacts', (b) => ArtifactList.parse(b), { signal })
}

export function fetchArtifact(id: string, signal?: AbortSignal): Promise<ArtifactDetail> {
  return request(path(id), (b) => ArtifactDetail.parse(b), { signal })
}

export function patchArtifact(id: string, patch: UpdateArtifactRequest): Promise<void> {
  return request(path(id), () => undefined, {
    method: 'PATCH',
    body: JSON.stringify(UpdateArtifactRequest.parse(patch))
  })
}

export function deleteArtifact(id: string): Promise<void> {
  return request(path(id), () => undefined, { method: 'DELETE' })
}

/** A signed URL for the iframe, valid for about a minute. Load it at once. */
export function fetchArtifactViewUrl(
  id: string,
  revisionId: string,
  signal?: AbortSignal
): Promise<ArtifactViewUrl> {
  const qs = new URLSearchParams({ rev: revisionId })
  return request(path(id, `/view-url?${qs}`), (b) => ArtifactViewUrl.parse(b), { signal })
}

export function fetchArtifactVersions(
  id: string,
  signal?: AbortSignal
): Promise<ArtifactRevisionSummary[]> {
  return request(path(id, '/versions'), (b) => RevisionList.parse(b), { signal })
}

export function revertArtifact(id: string, revisionId: string): Promise<{ revisionId: string }> {
  return request(path(id, '/revert'), (b) => RevisionResult.parse(b), {
    method: 'POST',
    body: JSON.stringify({ revisionId })
  })
}
