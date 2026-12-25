import { afterEach, describe, expect, it, vi } from 'vitest'
import { classifyDiscoveryError } from './discovery'
import { MAX_PAGES, listProviderRepos } from './repo-listing'

// Listing what a token can reach, per provider: which endpoint is asked,
// how a scope narrows it, and that nothing but names leaves this module.

type Route = (url: URL) => unknown | { status: number }

function serve(route: Route): string[] {
  const seen: string[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL) => {
      const url = new URL(String(input))
      seen.push(`${url.pathname}${url.search}`)
      const out = route(url)
      const status =
        out && typeof out === 'object' && 'status' in out ? (out as { status: number }).status : 200
      return new Response(JSON.stringify(status === 200 ? out : { message: 'no' }), {
        status,
        headers: { 'content-type': 'application/json' }
      })
    })
  )
  return seen
}

afterEach(() => vi.unstubAllGlobals())

const gh = (owner: string, name: string, extra: object = {}) => ({
  name,
  owner: { login: owner },
  default_branch: 'main',
  private: true,
  archived: false,
  ...extra
})

describe('listProviderRepos — GitHub', () => {
  it('lists an organization and reports the token account', async () => {
    const seen = serve((u) => {
      if (u.pathname === '/user') return { login: 'docs-bot' }
      if (u.pathname === '/orgs/acme/repos') return [gh('acme', 'handbook'), gh('acme', 'old', { archived: true })]
      return { status: 500 }
    })
    const out = await listProviderRepos({ provider: 'github', baseUrl: null }, 't', 'acme')
    expect(out.account).toBe('docs-bot')
    expect(out.complete).toBe(true)
    expect(out.repos).toEqual([
      { owner: 'acme', project: '', repo: 'handbook', defaultBranch: 'main', private: true, archived: false },
      { owner: 'acme', project: '', repo: 'old', defaultBranch: 'main', private: true, archived: true }
    ])
    expect(seen.some((p) => p.startsWith('/user/repos'))).toBe(false)
  })

  it('falls back to the token’s own repositories when the scope is a personal account', async () => {
    serve((u) => {
      if (u.pathname === '/user') return { login: 'ann' }
      if (u.pathname === '/orgs/ann/repos') return { status: 404 }
      if (u.pathname === '/user/repos') return [gh('Ann', 'notes'), gh('acme', 'handbook')]
      return { status: 500 }
    })
    const out = await listProviderRepos({ provider: 'github', baseUrl: null }, 't', 'ann')
    // Narrowed to the scope, whatever else the token can reach.
    expect(out.repos.map((r) => `${r.owner}/${r.repo}`)).toEqual(['Ann/notes'])
  })

  it('stops at the page cap and says the list is incomplete', async () => {
    const page = Array.from({ length: 100 }, (_, i) => gh('acme', `r${i}`))
    const seen = serve((u) => (u.pathname === '/user' ? { login: 'x' } : page))
    const out = await listProviderRepos({ provider: 'github', baseUrl: null }, 't', '')
    expect(out.complete).toBe(false)
    expect(out.repos).toHaveLength(100 * MAX_PAGES)
    expect(seen.filter((p) => p.startsWith('/user/repos'))).toHaveLength(MAX_PAGES)
  })

  it('uses the enterprise API base and still works without a user (app token)', async () => {
    const seen = serve((u) => (u.pathname.endsWith('/user') ? { status: 403 } : [gh('acme', 'a')]))
    const out = await listProviderRepos({ provider: 'github', baseUrl: 'https://git.corp.test' }, 't', '')
    expect(out.account).toBeNull()
    expect(out.repos).toHaveLength(1)
    expect(seen.every((p) => p.startsWith('/api/v3/'))).toBe(true)
  })

  it('throws a generic code when the token is refused', async () => {
    serve(() => ({ status: 401 }))
    await expect(listProviderRepos({ provider: 'github', baseUrl: null }, 't', '')).rejects.toThrow(
      'github_api_error:401'
    )
  })
})

describe('listProviderRepos — GitLab', () => {
  it('lists a group with its subgroups, addressed by full path', async () => {
    const seen = serve((u) => {
      if (u.pathname.endsWith('/user')) return { username: 'bot' }
      return [
        { path_with_namespace: 'acme/docs/handbook', default_branch: 'main', visibility: 'private' },
        { path_with_namespace: 'acme/site', default_branch: 'trunk', visibility: 'public', archived: true }
      ]
    })
    const out = await listProviderRepos({ provider: 'gitlab', baseUrl: null }, 't', 'acme/docs')
    expect(seen[1]).toContain('/api/v4/groups/acme%2Fdocs/projects?include_subgroups=true')
    expect(out.repos).toEqual([
      { owner: '', project: '', repo: 'acme/docs/handbook', defaultBranch: 'main', private: true, archived: false },
      { owner: '', project: '', repo: 'acme/site', defaultBranch: 'trunk', private: false, archived: true }
    ])
  })

  it('lists membership projects when there is no scope', async () => {
    const seen = serve((u) => (u.pathname.endsWith('/user') ? { username: 'bot' } : []))
    await listProviderRepos({ provider: 'gitlab', baseUrl: null }, 't', '')
    expect(seen[1]).toContain('/api/v4/projects?membership=true')
  })
})

describe('listProviderRepos — Azure DevOps', () => {
  it('lists an organization, taking the project from each repository', async () => {
    const seen = serve(() => ({
      value: [
        { name: 'docs', defaultBranch: 'refs/heads/main', project: { name: 'Platform' } },
        { name: 'retired', isDisabled: true, project: { name: 'Platform' } },
        { name: 'no-project' }
      ]
    }))
    const out = await listProviderRepos({ provider: 'azure', baseUrl: null }, 'pat', 'acme')
    expect(seen).toEqual(['/acme/_apis/git/repositories?api-version=7.1'])
    expect(out.repos).toEqual([
      { owner: 'acme', project: 'Platform', repo: 'docs', defaultBranch: 'main', private: true, archived: false },
      { owner: 'acme', project: 'Platform', repo: 'retired', defaultBranch: '', private: true, archived: true }
    ])
  })

  it('narrows to one project, and refuses to list without an organization', async () => {
    const seen = serve(() => ({ value: [] }))
    await listProviderRepos({ provider: 'azure', baseUrl: null }, 'pat', 'acme/Platform')
    expect(seen[0]).toBe('/acme/Platform/_apis/git/repositories?api-version=7.1')
    await expect(listProviderRepos({ provider: 'azure', baseUrl: null }, 'pat', '')).rejects.toThrow(
      'azure_scope_required'
    )
  })
})

describe('classifyDiscoveryError', () => {
  it('maps provider codes to what the admin is told', () => {
    expect(classifyDiscoveryError('github_api_error:401')).toBe('auth_failed')
    expect(classifyDiscoveryError('azure_auth_failed')).toBe('auth_failed')
    expect(classifyDiscoveryError('gitlab_api_error:403')).toBe('forbidden')
    expect(classifyDiscoveryError('gitlab_api_error:404')).toBe('not_found')
    expect(classifyDiscoveryError('azure_scope_required')).toBe('scope_required')
    expect(classifyDiscoveryError('fetch failed: getaddrinfo internal.host')).toBe('unreachable')
  })
})
