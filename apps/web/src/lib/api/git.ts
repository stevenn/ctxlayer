import {
  AdminGitConnectionRow,
  CreateGitConnectionRequest,
  AdminGitSourceRow,
  CreateGitSourceRequest,
  GitAcknowledgeReposRequest,
  GitAddReposRequest,
  GitAddReposResponse,
  GitDiscoverResponse,
  CreatePullRequestRequest,
  CreatePullRequestResult,
  GitDocStatus,
  GitOAuthConfigRequest,
  GitReviewUrlResult,
  GitSetCredentialRequest,
  ReplaceVisibilityRequest,
  UpdateGitConnectionRequest,
  UpdateGitSourceRequest
} from '@ctxlayer/shared'
import { z } from 'zod'
import { request } from './core'

// ----- admin: git sources -------------------------------------------------

const AdminGitSourceList = z.array(AdminGitSourceRow)
const gitSourcePath = (id: string) => `/api/admin/git-sources/${encodeURIComponent(id)}`

export function fetchAdminGitSources(signal?: AbortSignal): Promise<AdminGitSourceRow[]> {
  return request('/api/admin/git-sources', (b) => AdminGitSourceList.parse(b), { signal })
}

export function fetchAdminGitSource(id: string, signal?: AbortSignal): Promise<AdminGitSourceRow> {
  return request(gitSourcePath(id), (b) => AdminGitSourceRow.parse(b), { signal })
}

export function adminCreateGitSource(input: CreateGitSourceRequest): Promise<AdminGitSourceRow> {
  return request('/api/admin/git-sources', (b) => AdminGitSourceRow.parse(b), {
    method: 'POST',
    body: JSON.stringify(CreateGitSourceRequest.parse(input))
  })
}

export function adminPatchGitSource(id: string, patch: UpdateGitSourceRequest): Promise<void> {
  return request(gitSourcePath(id), () => undefined, {
    method: 'PATCH',
    body: JSON.stringify(UpdateGitSourceRequest.parse(patch))
  })
}

export function adminDeleteGitSource(id: string): Promise<void> {
  return request(gitSourcePath(id), () => undefined, { method: 'DELETE' })
}

// ----- admin: git connections (how a group of repos signs in) -------------

const gitConnectionPath = (id: string) => `/api/admin/git-connections/${encodeURIComponent(id)}`

export function fetchAdminGitConnections(signal?: AbortSignal): Promise<AdminGitConnectionRow[]> {
  return request('/api/admin/git-connections', (b) => z.array(AdminGitConnectionRow).parse(b), {
    signal
  })
}

export function fetchAdminGitConnection(
  id: string,
  signal?: AbortSignal
): Promise<AdminGitConnectionRow> {
  return request(gitConnectionPath(id), (b) => AdminGitConnectionRow.parse(b), { signal })
}

export function adminCreateGitConnection(
  body: CreateGitConnectionRequest
): Promise<AdminGitConnectionRow> {
  return request('/api/admin/git-connections', (b) => AdminGitConnectionRow.parse(b), {
    method: 'POST',
    body: JSON.stringify(CreateGitConnectionRequest.parse(body))
  })
}

/** Deletes the connection with its repositories, tokens and access rules. */
export function adminDeleteGitConnection(id: string): Promise<void> {
  return request(`${gitConnectionPath(id)}?repos=delete`, () => undefined, { method: 'DELETE' })
}

export function adminPatchGitConnection(
  id: string,
  patch: UpdateGitConnectionRequest
): Promise<void> {
  return request(gitConnectionPath(id), () => undefined, {
    method: 'PATCH',
    body: JSON.stringify(UpdateGitConnectionRequest.parse(patch))
  })
}

/** List what the connection's credential can reach — also its "test" call. */
export function adminDiscoverGitRepos(id: string): Promise<GitDiscoverResponse> {
  return request(`${gitConnectionPath(id)}/discover`, (b) => GitDiscoverResponse.parse(b), {
    method: 'POST'
  })
}

export function adminAddGitRepos(id: string, body: GitAddReposRequest): Promise<GitAddReposResponse> {
  return request(`${gitConnectionPath(id)}/repos`, (b) => GitAddReposResponse.parse(b), {
    method: 'POST',
    body: JSON.stringify(GitAddReposRequest.parse(body))
  })
}

export function adminAcknowledgeGitRepos(
  id: string,
  body: GitAcknowledgeReposRequest
): Promise<void> {
  return request(`${gitConnectionPath(id)}/discovered/acknowledge`, () => undefined, {
    method: 'POST',
    body: JSON.stringify(GitAcknowledgeReposRequest.parse(body))
  })
}

export function adminPutGitConnectionVisibility(
  id: string,
  payload: ReplaceVisibilityRequest
): Promise<void> {
  return request(`${gitConnectionPath(id)}/visibility`, () => undefined, {
    method: 'PUT',
    body: JSON.stringify(ReplaceVisibilityRequest.parse(payload))
  })
}

export function adminPutGitSharedCredential(id: string, body: { token: string }): Promise<void> {
  return request(`${gitConnectionPath(id)}/shared-credentials`, () => undefined, {
    method: 'PUT',
    body: JSON.stringify(GitSetCredentialRequest.parse(body))
  })
}

export function adminDeleteGitSharedCredential(id: string): Promise<void> {
  return request(`${gitConnectionPath(id)}/shared-credentials`, () => undefined, {
    method: 'DELETE'
  })
}

export function adminPutGitConnectionOAuth(id: string, body: GitOAuthConfigRequest): Promise<void> {
  return request(`${gitConnectionPath(id)}/oauth`, () => undefined, {
    method: 'PUT',
    body: JSON.stringify(GitOAuthConfigRequest.parse(body))
  })
}

export function adminDeleteGitConnectionOAuth(id: string): Promise<void> {
  return request(`${gitConnectionPath(id)}/oauth`, () => undefined, { method: 'DELETE' })
}

// ----- admin: git sources, continued --------------------------------------

export function adminSyncGitSource(id: string): Promise<void> {
  return request(`${gitSourcePath(id)}/sync`, () => undefined, { method: 'POST' })
}

// Self-designate MY connection as the scheduled-sync identity (server binds
// it to the caller — there is no way to designate someone else's tokens).
export function adminPutGitSyncIdentity(id: string): Promise<void> {
  return request(`${gitSourcePath(id)}/sync-identity`, () => undefined, { method: 'PUT' })
}

export function adminDeleteGitSyncIdentity(id: string): Promise<void> {
  return request(`${gitSourcePath(id)}/sync-identity`, () => undefined, { method: 'DELETE' })
}

// ----- per-doc git status / write-back ------------------------------------

const GitDocSource = z.object({ markdown: z.string() })

// 404 ⇒ the doc isn't git-backed; callers treat that as "no git panel".
export function fetchDocGitStatus(id: string, signal?: AbortSignal): Promise<GitDocStatus> {
  return request(`/api/docs/${encodeURIComponent(id)}/git`, (b) => GitDocStatus.parse(b), {
    signal
  })
}

export function fetchDocGitSource(id: string, signal?: AbortSignal): Promise<{ markdown: string }> {
  return request(`/api/docs/${encodeURIComponent(id)}/git/source`, (b) => GitDocSource.parse(b), {
    signal
  })
}

/**
 * Discard local edits: re-import the repo's current version of this doc.
 * The caller must tear down its collab provider BEFORE calling (the local
 * Y state would re-upload the discarded edits on reconnect) and reload
 * after.
 */
export function revertGitDoc(id: string): Promise<void> {
  return request(`/api/docs/${encodeURIComponent(id)}/git/revert`, () => undefined, {
    method: 'POST'
  })
}

export function proposeGitPullRequest(
  id: string,
  markdown: string
): Promise<CreatePullRequestResult> {
  return request(
    `/api/docs/${encodeURIComponent(id)}/git/pull-request`,
    (b) => CreatePullRequestResult.parse(b),
    {
      method: 'POST',
      body: JSON.stringify(CreatePullRequestRequest.parse({ markdown }))
    }
  )
}

/**
 * Commit the change to a branch and get the provider's New-PR deep-link to
 * open in a new tab (review + open in the provider's own UI). Reuses the
 * pull-request request body (markdown).
 */
export function prepareGitReviewUrl(id: string, markdown: string): Promise<GitReviewUrlResult> {
  return request(
    `/api/docs/${encodeURIComponent(id)}/git/review-url`,
    (b) => GitReviewUrlResult.parse(b),
    {
      method: 'POST',
      body: JSON.stringify(CreatePullRequestRequest.parse({ markdown }))
    }
  )
}

export function putGitUserCredential(sourceId: string, token: string): Promise<void> {
  return request(`/api/git-sources/${encodeURIComponent(sourceId)}/credentials`, () => undefined, {
    method: 'PUT',
    body: JSON.stringify(GitSetCredentialRequest.parse({ token }))
  })
}

/**
 * Clear the caller's own stored git credential (PAT or OAuth tokens) for a
 * source. Needed before re-connecting under a corrected OAuth scope — the
 * oauth/start route refreshes an existing token (keeping its audience) rather
 * than re-authorizing, so a wrong-audience token must be deleted first.
 */
export function deleteGitUserCredential(sourceId: string): Promise<void> {
  return request(`/api/git-sources/${encodeURIComponent(sourceId)}/credentials`, () => undefined, {
    method: 'DELETE'
  })
}
