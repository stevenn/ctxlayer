import {
  AttachDocRequest,
  AttachSkillRequest,
  CreateSkillRequest,
  DocAttachmentRef,
  DocContent,
  RestoreRequest,
  SkillContentSaveResult,
  SkillDetail,
  SkillLifecycleResult,
  SkillPublishBlocked,
  SkillReviewDecision,
  SkillReviewDetail,
  SkillRevisionSummary,
  SkillSummary,
  UpdateSkillRequest,
  type SkillLifecycleAction,
  type SkillPublishIssue
} from '@ctxlayer/shared'
import { z } from 'zod'
import { ApiError, request } from './core'

// ----- skills -------------------------------------------------------------

const SkillList = z.array(SkillSummary)
const CreateSkillResult = z.object({ id: z.string(), slug: z.string() })
const RestoreResult = z.object({ revisionId: z.string() })
const SkillRevisionList = z.array(SkillRevisionSummary)
const DocAttachmentList = z.array(DocAttachmentRef)

export interface FetchSkillsOpts {
  status?: 'draft' | 'published' | 'archived' | 'all'
}

export function fetchSkills(
  opts: FetchSkillsOpts = {},
  signal?: AbortSignal
): Promise<SkillSummary[]> {
  const qs = opts.status ? `?status=${encodeURIComponent(opts.status)}` : ''
  return request(`/api/skills${qs}`, (b) => SkillList.parse(b), { signal })
}

export function fetchSkill(id: string, signal?: AbortSignal): Promise<SkillDetail> {
  return request(`/api/skills/${encodeURIComponent(id)}`, (b) => SkillDetail.parse(b), {
    signal
  })
}

export function createSkill(input: CreateSkillRequest): Promise<{ id: string; slug: string }> {
  return request('/api/skills', (b) => CreateSkillResult.parse(b), {
    method: 'POST',
    body: JSON.stringify(CreateSkillRequest.parse(input))
  })
}

export function patchSkill(id: string, patch: UpdateSkillRequest): Promise<void> {
  return request(`/api/skills/${encodeURIComponent(id)}`, () => undefined, {
    method: 'PATCH',
    body: JSON.stringify(UpdateSkillRequest.parse(patch))
  })
}

/** A publish the server refused because a pre-publish check failed. */
export class PublishBlockedError extends Error {
  constructor(public issues: SkillPublishIssue[]) {
    super('publish blocked')
  }
}

/**
 * The only way a skill changes lifecycle state (publish / unpublish /
 * archive / restore / withdraw). A blocked publish (422) is rethrown as
 * `PublishBlockedError` carrying the issues to show.
 */
export async function skillLifecycle(
  id: string,
  action: SkillLifecycleAction
): Promise<SkillLifecycleResult> {
  try {
    return await request(
      `/api/skills/${encodeURIComponent(id)}/lifecycle`,
      (b) => SkillLifecycleResult.parse(b),
      { method: 'POST', body: JSON.stringify({ action }) }
    )
  } catch (err) {
    if (err instanceof ApiError && err.status === 422) {
      const blocked = SkillPublishBlocked.safeParse(err.body)
      if (blocked.success) throw new PublishBlockedError(blocked.data.issues)
    }
    throw err
  }
}

/** Admin: the candidate awaiting review, next to the live copy. */
export function fetchSkillReview(id: string, signal?: AbortSignal): Promise<SkillReviewDetail> {
  return request(
    `/api/skills/${encodeURIComponent(id)}/review`,
    (b) => SkillReviewDetail.parse(b),
    { signal }
  )
}

/** Admin: approve or reject a pending publish request. */
export function decideSkillReview(id: string, body: SkillReviewDecision): Promise<void> {
  return request(`/api/skills/${encodeURIComponent(id)}/review`, () => undefined, {
    method: 'POST',
    body: JSON.stringify(SkillReviewDecision.parse(body))
  })
}

export function deleteSkill(id: string): Promise<void> {
  return request(`/api/skills/${encodeURIComponent(id)}`, () => undefined, { method: 'DELETE' })
}

export function fetchSkillContent(id: string, signal?: AbortSignal): Promise<DocContent> {
  return request(`/api/skills/${encodeURIComponent(id)}/content`, (b) => DocContent.parse(b), {
    signal
  })
}

/** Download URL for one skill's SKILL.md (GET, cookie-auth — use in a link/anchor). */
export function skillExportUrl(id: string): string {
  return `/api/skills/${encodeURIComponent(id)}/export`
}

/** Download URL for the whole published library as a zip of `<slug>/SKILL.md`. */
export function skillsBundleUrl(): string {
  return '/api/skills/export.zip'
}

// See putDocContent: `explicit: false` opts a background autosave into
// coalescing (`?mode=autosave`); the default cuts a distinct revision.
export function putSkillContent(
  id: string,
  content: DocContent,
  opts: { explicit?: boolean; signal?: AbortSignal } = {}
): Promise<SkillContentSaveResult> {
  const qs = opts.explicit === false ? '?mode=autosave' : ''
  return request(
    `/api/skills/${encodeURIComponent(id)}/content${qs}`,
    (b) => SkillContentSaveResult.parse(b),
    {
      method: 'PUT',
      body: JSON.stringify(DocContent.parse(content)),
      signal: opts.signal
    }
  )
}

export function fetchSkillRevisions(
  id: string,
  signal?: AbortSignal
): Promise<SkillRevisionSummary[]> {
  return request(
    `/api/skills/${encodeURIComponent(id)}/revisions`,
    (b) => SkillRevisionList.parse(b),
    { signal }
  )
}

export function restoreSkillRevision(
  id: string,
  body: RestoreRequest
): Promise<{ revisionId: string }> {
  return request(`/api/skills/${encodeURIComponent(id)}/restore`, (b) => RestoreResult.parse(b), {
    method: 'POST',
    body: JSON.stringify(RestoreRequest.parse(body))
  })
}

export function fetchSkillRevisionContent(
  id: string,
  revisionId: string,
  signal?: AbortSignal
): Promise<DocContent> {
  return request(
    `/api/skills/${encodeURIComponent(id)}/revisions/${encodeURIComponent(revisionId)}/content`,
    (b) => DocContent.parse(b),
    { signal }
  )
}

// ----- attachments --------------------------------------------------------

export function attachSkill(input: AttachSkillRequest): Promise<void> {
  return request('/api/skill-attachments', () => undefined, {
    method: 'POST',
    body: JSON.stringify(AttachSkillRequest.parse(input))
  })
}

export function detachSkill(input: AttachSkillRequest): Promise<void> {
  return request('/api/skill-attachments', () => undefined, {
    method: 'DELETE',
    body: JSON.stringify(AttachSkillRequest.parse(input))
  })
}

export function fetchDocAttachments(
  docId: string,
  signal?: AbortSignal
): Promise<DocAttachmentRef[]> {
  const qs = new URLSearchParams({ docId })
  return request(`/api/doc-attachments?${qs}`, (b) => DocAttachmentList.parse(b), {
    signal
  })
}

export function attachDoc(input: AttachDocRequest): Promise<void> {
  return request('/api/doc-attachments', () => undefined, {
    method: 'POST',
    body: JSON.stringify(AttachDocRequest.parse(input))
  })
}

export function detachDoc(input: AttachDocRequest): Promise<void> {
  return request('/api/doc-attachments', () => undefined, {
    method: 'DELETE',
    body: JSON.stringify(AttachDocRequest.parse(input))
  })
}
