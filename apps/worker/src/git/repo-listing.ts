/**
 * List the repositories a token can reach on a git provider — the raw
 * material for "pick repos from a list" and the hourly check for new ones.
 * One REST listing per provider, no clone, same `providerCall` as the
 * per-repo clients (so: https re-asserted per hop, capped reads, bodies never
 * logged, generic error codes).
 *
 * `scope` narrows the listing to one account: a GitHub owner/org, a GitLab
 * group path, an Azure DevOps organization (or `organization/project`). Azure
 * has no "everything I can see" listing, so there it is required.
 *
 * Names come from the provider and are untrusted: they are length-capped here
 * and only ever shown as text or bound as SQL parameters.
 */

import type { GitProvider } from '@ctxlayer/shared'
import { azureBase, githubApiBase, gitlabApiBase } from './url'
import { asObj, enc, providerCall, type CallResult } from './provider-util'

export interface ListedRepo {
  owner: string
  project: string
  repo: string
  defaultBranch: string
  private: boolean
  archived: boolean
}

export interface RepoListing {
  repos: ListedRepo[]
  /** False when the listing was cut at the page cap — more exist. */
  complete: boolean
  /** The account the token belongs to, when the provider says. */
  account: string | null
}

export interface ListingTarget {
  provider: GitProvider
  baseUrl: string | null
}

const PER_PAGE = 100
/** 10 pages = 1000 repos; past that the admin narrows with a scope. */
export const MAX_PAGES = 10
const NAME_MAX = 200

export async function listProviderRepos(
  target: ListingTarget,
  token: string,
  scope: string
): Promise<RepoListing> {
  switch (target.provider) {
    case 'github':
      return listGitHub(githubApiBase(target.baseUrl), token, scope.trim())
    case 'gitlab':
      return listGitLab(gitlabApiBase(target.baseUrl), token, scope.trim())
    case 'azure':
      return listAzure(azureBase(target.baseUrl), token, scope.trim())
    default:
      throw new Error(`git_provider_unknown:${String(target.provider)}`)
  }
}

function str(v: unknown): string {
  return typeof v === 'string' ? v.slice(0, NAME_MAX) : ''
}

function rows(json: unknown): Array<Record<string, unknown>> {
  return Array.isArray(json) ? (json as Array<Record<string, unknown>>) : []
}

/** Walk `?page=N` listings until a short page or the cap. */
async function paged(
  fetchPage: (page: number) => Promise<CallResult>
): Promise<{ items: Array<Record<string, unknown>>; complete: boolean; status: number }> {
  const items: Array<Record<string, unknown>> = []
  for (let page = 1; page <= MAX_PAGES; page++) {
    const r = await fetchPage(page)
    if (r.status === 404) return { items, complete: true, status: 404 }
    const batch = rows(r.json)
    items.push(...batch)
    if (batch.length < PER_PAGE) return { items, complete: true, status: r.status }
  }
  return { items, complete: false, status: 200 }
}

// ── GitHub ────────────────────────────────────────────────────────────────

async function listGitHub(api: string, token: string, scope: string): Promise<RepoListing> {
  const call = (path: string, allow?: number[]) =>
    providerCall({
      provider: 'github',
      method: 'GET',
      url: `${api}${path}`,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'ctxlayer'
      },
      allow
    })
  // An app installation token has no user; that is not a failure.
  const me = await call('/user', [403, 404])
  const account = str(asObj(me.json).login) || null

  let listed = scope
    ? await paged((p) =>
        call(`/orgs/${enc(scope)}/repos?type=all&sort=full_name&per_page=${PER_PAGE}&page=${p}`, [404])
      )
    : null
  // Not an organization (a personal account), or no scope: everything the
  // token can reach, narrowed to the owner afterwards.
  if (!listed || listed.status === 404) {
    listed = await paged((p) =>
      call(
        `/user/repos?affiliation=owner,collaborator,organization_member&sort=full_name&per_page=${PER_PAGE}&page=${p}`
      )
    )
  }
  const want = scope.toLowerCase()
  const repos: ListedRepo[] = []
  for (const r of listed.items) {
    const owner = str(asObj(r.owner).login)
    const repo = str(r.name)
    if (!owner || !repo) continue
    if (want && owner.toLowerCase() !== want) continue
    repos.push({
      owner,
      project: '',
      repo,
      defaultBranch: str(r.default_branch),
      private: r.private === true,
      archived: r.archived === true
    })
  }
  return { repos, complete: listed.complete, account }
}

// ── GitLab ────────────────────────────────────────────────────────────────

async function listGitLab(api: string, token: string, scope: string): Promise<RepoListing> {
  const call = (path: string, allow?: number[]) =>
    providerCall({
      provider: 'gitlab',
      method: 'GET',
      url: `${api}${path}`,
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', 'User-Agent': 'ctxlayer' },
      allow
    })
  // A project or group access token may not read /user.
  const me = await call('/user', [403, 404])
  const account = str(asObj(me.json).username) || null
  const q = `simple=true&order_by=path&sort=asc&per_page=${PER_PAGE}`
  const listed = scope
    ? await paged((p) => call(`/groups/${enc(scope)}/projects?include_subgroups=true&${q}&page=${p}`))
    : await paged((p) => call(`/projects?membership=true&${q}&page=${p}`))
  const repos: ListedRepo[] = []
  for (const r of listed.items) {
    // GitLab addresses a project by its full path; that is our `repo`.
    const repo = str(r.path_with_namespace)
    if (!repo) continue
    repos.push({
      owner: '',
      project: '',
      repo,
      defaultBranch: str(r.default_branch),
      private: r.visibility !== 'public',
      archived: r.archived === true
    })
  }
  return { repos, complete: listed.complete, account }
}

// ── Azure DevOps ──────────────────────────────────────────────────────────

async function listAzure(base: string, token: string, scope: string): Promise<RepoListing> {
  const [org, ...rest] = scope.split('/').filter(Boolean)
  if (!org) throw new Error('azure_scope_required')
  const project = rest.join('/')
  const isJwt = token.split('.').length === 3 && token.startsWith('eyJ')
  const path = project ? `${enc(org)}/${enc(project)}` : enc(org)
  const r = await providerCall({
    provider: 'azure',
    method: 'GET',
    url: `${base}/${path}/_apis/git/repositories?api-version=7.1`,
    headers: {
      Authorization: isJwt ? `Bearer ${token}` : `Basic ${btoa(`:${token}`)}`,
      Accept: 'application/json',
      'User-Agent': 'ctxlayer'
    }
  })
  const repos: ListedRepo[] = []
  for (const v of rows(asObj(r.json).value)) {
    const repo = str(v.name)
    const proj = str(asObj(v.project).name)
    if (!repo || !proj) continue
    repos.push({
      owner: org.slice(0, NAME_MAX),
      project: proj,
      repo,
      defaultBranch: str(v.defaultBranch).replace(/^refs\/heads\//, ''),
      private: asObj(v.project).visibility !== 'public',
      archived: v.isDisabled === true
    })
  }
  // One call returns every repository; the provider does not page it.
  return { repos, complete: true, account: null }
}
