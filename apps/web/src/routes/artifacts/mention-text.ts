/** Finding mentions in the plain text of a comment. */

/**
 * What is being typed after an `@`, up to the caret, and where that `@` is. Null
 * when no name is being typed: an `@` inside a word is an email address, and one
 * followed by a name that was already picked is done.
 */
export function mentionBeing(
  text: string,
  caret: number,
  picked: string[]
): { at: number; query: string } | null {
  const before = text.slice(0, caret)
  const at = before.lastIndexOf('@')
  if (at < 0 || (at > 0 && !/[\s([{"']/.test(before[at - 1] ?? ''))) return null
  const query = before.slice(at + 1)
  if (query.length > 60 || !/^[^\s]/.test(query) || query.includes('\n')) return null
  return picked.some((label) => query.startsWith(label)) ? null : { at, query }
}

/** Where the mention that ends at the caret starts. Null when there is none. */
export function mentionEndingAt(text: string, caret: number, labels: string[]): number | null {
  let end = 0
  for (const piece of mentionPieces(text, labels)) {
    end += piece.text.length
    if (end === caret && piece.mention) return end - piece.text.length
  }
  return null
}

/** The text in pieces, with the `@name` of each mention as a piece of its own. */
export function mentionPieces(
  text: string,
  labels: string[]
): { text: string; mention: boolean }[] {
  // The longest name first: "@Ann Peeters" is not a mention of "Ann".
  const names = [...labels].sort((a, b) => b.length - a.length).map((l) => `@${l}`)
  const pieces: { text: string; mention: boolean }[] = []
  let plain = 0
  let i = names.length > 0 ? text.indexOf('@') : -1
  while (i >= 0) {
    const name = names.find((n) => text.startsWith(n, i))
    if (name) {
      if (i > plain) pieces.push({ text: text.slice(plain, i), mention: false })
      pieces.push({ text: name, mention: true })
      plain = i + name.length
    }
    i = text.indexOf('@', name ? plain : i + 1)
  }
  if (plain < text.length) pieces.push({ text: text.slice(plain), mention: false })
  return pieces
}
