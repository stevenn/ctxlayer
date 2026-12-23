/**
 * Finding a colleague in a list by what is typed. Shared, so that the app can
 * suggest names on every key without a request, by the rule the server has.
 */

interface Named {
  email: string
  name?: string | null
}

/** Without case and accents, so "jose" finds "José". */
const fold = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
export const wordsOf = (s: string) =>
  fold(s)
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)

/**
 * People for whom every word typed starts a word of their name, or of their
 * address before the `@`: the domain is the same for nearly everyone. Text with
 * an `@` is the start of an address.
 */
export function searchPeople<P extends Named>(people: P[], query: string, limit: number): P[] {
  const address = query.includes('@') ? query.trim().toLowerCase() : null
  const typed = wordsOf(query)
  if (typed.length === 0) return []
  const label = (p: P) => p.name ?? p.email
  return people
    .filter((p) => {
      if (address !== null) return p.email.toLowerCase().startsWith(address)
      const words = wordsOf(`${p.name ?? ''} ${p.email.split('@')[0]}`)
      return typed.every((t) => words.some((w) => w.startsWith(t)))
    })
    .sort((a, b) => label(a).localeCompare(label(b)) || a.email.localeCompare(b.email))
    .slice(0, limit)
}
