import {
  ArtifactComments,
  type ArtifactQuote,
  CreateArtifactCommentRequest,
  UpdateArtifactCommentRequest
} from '@ctxlayer/shared'
import { request } from './core'

const path = (id: string, rest = '') => `/api/artifacts/${encodeURIComponent(id)}/comments${rest}`
const commentPath = (id: string, commentId: string, rest = '') =>
  path(id, `/${encodeURIComponent(commentId)}${rest}`)

export function fetchArtifactComments(id: string, signal?: AbortSignal): Promise<ArtifactComments> {
  return request(path(id), (b) => ArtifactComments.parse(b), { signal })
}

/** Without a thread, this starts one: on the quote, or on the whole page. */
export function postArtifactComment(
  id: string,
  text: string,
  on: { threadId?: string; quote?: ArtifactQuote } = {}
): Promise<void> {
  return request(path(id), () => undefined, {
    method: 'POST',
    body: JSON.stringify(CreateArtifactCommentRequest.parse({ text, ...on }))
  })
}

export function editArtifactComment(id: string, commentId: string, text: string): Promise<void> {
  return request(commentPath(id, commentId), () => undefined, {
    method: 'PATCH',
    body: JSON.stringify(UpdateArtifactCommentRequest.parse({ text }))
  })
}

export function deleteArtifactComment(id: string, commentId: string): Promise<void> {
  return request(commentPath(id, commentId), () => undefined, { method: 'DELETE' })
}

export function resolveArtifactThread(
  id: string,
  threadId: string,
  resolved: boolean
): Promise<void> {
  return request(commentPath(id, threadId, '/resolved'), () => undefined, {
    method: 'PUT',
    body: JSON.stringify({ resolved })
  })
}

/** The caller has seen everything up to this one. */
export function markArtifactCommentsRead(id: string, seq: number): Promise<void> {
  return request(path(id, '/read'), () => undefined, {
    method: 'PUT',
    body: JSON.stringify({ seq })
  })
}
