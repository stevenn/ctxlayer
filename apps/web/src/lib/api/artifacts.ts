import {
  AdminArtifact,
  ArtifactDetail,
  ArtifactGrant,
  ArtifactPublicLink,
  ArtifactRevisionSummary,
  ArtifactSummary,
  ArtifactViewUrl,
  SetArtifactGrantRequest,
  SetArtifactPublicLinkRequest,
  TransferArtifactRequest,
  UpdateArtifactRequest,
  type ArtifactGrantLevel
} from '@ctxlayer/shared'
import { z } from 'zod'
import { request } from './core'

const ArtifactList = z.array(ArtifactSummary)
const AdminList = z.array(AdminArtifact)
const GrantList = z.array(ArtifactGrant)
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

export function fetchArtifactGrants(id: string, signal?: AbortSignal): Promise<ArtifactGrant[]> {
  return request(path(id, '/grants'), (b) => GrantList.parse(b), { signal })
}

const grantPath = (id: string, kind: ArtifactGrant['kind'], granteeId: string) =>
  path(id, `/grants/${kind}/${encodeURIComponent(granteeId)}`)

export function setArtifactGrant(
  id: string,
  kind: ArtifactGrant['kind'],
  granteeId: string,
  level: ArtifactGrantLevel
): Promise<void> {
  return request(grantPath(id, kind, granteeId), () => undefined, {
    method: 'PUT',
    body: JSON.stringify(SetArtifactGrantRequest.parse({ level }))
  })
}

export function removeArtifactGrant(
  id: string,
  kind: ArtifactGrant['kind'],
  granteeId: string
): Promise<void> {
  return request(grantPath(id, kind, granteeId), () => undefined, { method: 'DELETE' })
}

/** The previous owner keeps edit access. */
export function transferArtifact(id: string, userId: string): Promise<void> {
  return request(path(id, '/transfer'), () => undefined, {
    method: 'POST',
    body: JSON.stringify(TransferArtifactRequest.parse({ userId }))
  })
}

/** Make the public link, or have it show this version. */
export function setArtifactPublicLink(id: string, revisionId: string): Promise<ArtifactPublicLink> {
  return request(path(id, '/public-link'), (b) => ArtifactPublicLink.parse(b), {
    method: 'PUT',
    body: JSON.stringify(SetArtifactPublicLinkRequest.parse({ revisionId }))
  })
}

export function removeArtifactPublicLink(id: string): Promise<void> {
  return request(path(id, '/public-link'), () => undefined, { method: 'DELETE' })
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

// ----- admin: any page, by title and owner ----------------------------------

const adminPath = (id: string, rest = '') => `/api/admin/artifacts/${encodeURIComponent(id)}${rest}`

export function adminFetchArtifacts(signal?: AbortSignal): Promise<AdminArtifact[]> {
  return request('/api/admin/artifacts', (b) => AdminList.parse(b), { signal })
}

/** The previous owner keeps edit access. */
export function adminTransferArtifact(id: string, userId: string): Promise<void> {
  return request(adminPath(id, '/transfer'), () => undefined, {
    method: 'POST',
    body: JSON.stringify(TransferArtifactRequest.parse({ userId }))
  })
}

export function adminRemovePublicLink(id: string): Promise<void> {
  return request(adminPath(id, '/public-link'), () => undefined, { method: 'DELETE' })
}

export function adminDeleteArtifact(id: string): Promise<void> {
  return request(adminPath(id), () => undefined, { method: 'DELETE' })
}
