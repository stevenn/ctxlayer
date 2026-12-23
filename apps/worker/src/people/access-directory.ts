/**
 * The people Cloudflare Access knows: everyone who has signed in to any app
 * behind the same Access account, so also people who never opened ctxlayer.
 * Fetched when somebody looks for a person and kept for a few minutes; there is
 * no scheduled copy. Off unless Access sign-in and the API token are configured.
 */

import { accessTrustConfigured } from '../auth/cf-access'
import { setAccessNames } from '../db/queries/users'
import type { Env } from '../env'

export interface DirectoryPerson {
  /** Lower case. */
  email: string
  name: string | null
}

const KEEP_MS = 5 * 60_000
/** After a failure, how long searches go without asking Access again. */
const RETRY_MS = 30_000
const TIMEOUT_MS = 5_000
const PAGE_SIZE = 1000
const MAX_PAGES = 10
const NAME_MAX = 200

// Per isolate. Only finished results: a promise must not outlive its request.
let kept: { account: string; people: DirectoryPerson[]; fetchedAt: number } | null = null
let failed: { account: string; at: number } | null = null

/** For tests: forget what was fetched. */
export function resetAccessDirectory(): void {
  kept = null
  failed = null
}

export function accessDirectoryConfigured(env: Env): boolean {
  return accessTrustConfigured(env) && !!env.CF_ACCESS_ACCOUNT_ID && !!env.CF_ACCESS_API_TOKEN
}

/**
 * Everyone in the directory. Never throws: when Access does not answer, the
 * previous list, else nobody. `fresh` skips a list that is still kept.
 */
export async function accessDirectory(
  env: Env,
  { fresh = false } = {}
): Promise<DirectoryPerson[]> {
  if (!accessDirectoryConfigured(env)) return []
  const account = env.CF_ACCESS_ACCOUNT_ID ?? ''
  const mine = kept?.account === account ? kept : null
  const now = Date.now()
  if (mine && !fresh && now - mine.fetchedAt < KEEP_MS) return mine.people
  if (failed?.account === account && now - failed.at < RETRY_MS) return mine?.people ?? []

  let people: DirectoryPerson[]
  try {
    people = await fetchDirectory(env, account)
  } catch (err) {
    // The status or the error's name only: never a response body.
    console.error('[people] Access user list failed', err instanceof Error ? err.message : 'error')
    failed = { account, at: now }
    return mine?.people ?? []
  }
  kept = { account, people, fetchedAt: now }
  failed = null
  try {
    await setAccessNames(env, people)
  } catch (err) {
    console.error('[people] storing names failed', err)
  }
  return people
}

async function fetchDirectory(env: Env, account: string): Promise<DirectoryPerson[]> {
  const people = new Map<string, DirectoryPerson>()
  const signal = AbortSignal.timeout(TIMEOUT_MS)
  for (let page = 1; page <= MAX_PAGES; page++) {
    const res = await fetch(
      `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(account)}/access/users?per_page=${PAGE_SIZE}&page=${page}`,
      { headers: { authorization: `Bearer ${env.CF_ACCESS_API_TOKEN}` }, signal }
    )
    if (!res.ok) {
      await res.body?.cancel()
      throw new Error(`status ${res.status}`)
    }
    const body = (await res.json()) as { result?: unknown }
    if (!Array.isArray(body.result)) throw new Error('unexpected response')
    for (const row of body.result as { email?: unknown; name?: unknown }[]) {
      const email = typeof row?.email === 'string' ? row.email.trim().toLowerCase() : ''
      if (!email.includes('@')) continue
      const name = typeof row.name === 'string' ? row.name.replace(/\s+/g, ' ').trim() : ''
      people.set(email, { email, name: name.slice(0, NAME_MAX) || null })
    }
    if (body.result.length < PAGE_SIZE) break
  }
  return [...people.values()]
}
