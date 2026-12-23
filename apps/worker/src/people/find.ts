/**
 * Finding a colleague by name or email address, among ctxlayer's own accounts
 * and the people Cloudflare Access knows (access-directory.ts). Shared by the
 * people search in the app and by `share_artifact`.
 */

import { audit } from '../audit/log'
import { addAccessAccount, findByEmail, listUserRefs } from '../db/queries/users'
import type { Env } from '../env'
import { accessDirectory } from './access-directory'

export interface Person {
  /** Null for someone who has no ctxlayer account yet. */
  id: string | null
  email: string
  name: string | null
}

export async function listPeople(env: Env): Promise<Person[]> {
  // The directory first: fetching it can fill in names of accounts.
  const directory = await accessDirectory(env)
  const accounts = await listUserRefs(env)
  const known = new Set(accounts.map((a) => a.email.toLowerCase()))
  return [
    ...accounts,
    ...directory.filter((d) => !known.has(d.email)).map((d) => ({ id: null, ...d }))
  ]
}

/** Without case and accents, so "jose" finds "José". */
const fold = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
const wordsOf = (s: string) =>
  fold(s)
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)

/**
 * People for whom every word typed starts a word of their name, or of their
 * address before the `@`: the domain is the same for nearly everyone. Text with
 * an `@` is the start of an address.
 */
export function searchPeople(people: Person[], query: string, limit: number): Person[] {
  const address = query.includes('@') ? query.trim().toLowerCase() : null
  const typed = wordsOf(query)
  if (typed.length === 0) return []
  const label = (p: Person) => p.name ?? p.email
  return people
    .filter((p) => {
      if (address !== null) return p.email.toLowerCase().startsWith(address)
      const words = wordsOf(`${p.name ?? ''} ${p.email.split('@')[0]}`)
      return typed.every((t) => words.some((w) => w.startsWith(t)))
    })
    .sort((a, b) => label(a).localeCompare(label(b)) || a.email.localeCompare(b.email))
    .slice(0, limit)
}

/** Exactly this email address, else everyone with exactly this full name. */
export function matchPerson(people: Person[], ref: string): Person[] {
  const email = ref.trim().toLowerCase()
  const byEmail = people.filter((p) => p.email.toLowerCase() === email)
  if (byEmail.length > 0) return byEmail
  const name = wordsOf(ref).join(' ')
  return name ? people.filter((p) => p.name && wordsOf(p.name).join(' ') === name) : []
}

/**
 * The account of someone in the directory, made if they have none yet, so that
 * they can be given access before their first sign-in. That sign-in takes the
 * account over (`upsertUser`). Null when neither ctxlayer nor Access knows them.
 */
export async function accountFor(env: Env, email: string, actorId: string): Promise<string | null> {
  const existing = await findByEmail(env, email)
  if (existing) return existing.id
  const person = (await accessDirectory(env)).find((d) => d.email === email.trim().toLowerCase())
  if (!person) return null
  const added = await addAccessAccount(env, person)
  if (added) await audit(env, { actorId, action: 'user.add_from_directory', target: added })
  return added ?? (await findByEmail(env, person.email))?.id ?? null
}
