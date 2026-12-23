import { mentionLabel, type ArtifactComment } from '@ctxlayer/shared'
import { addComment, FULL_MESSAGE, readComments } from '../../artifacts/comments'
import { artifactUrl } from '../../artifacts/publish'
import { ARTIFACT_INLINE_BYTES, BUILTIN_INPUT_SHAPES } from '../builtin-schemas'
import type { Env } from '../../env'
import { accountFor, listPeople, theOnePerson, type Person } from '../../people/find'
import { sanitizeUntrustedStructured, sanitizeUntrustedText } from '../provenance'
import { errText } from '../tool-result'
import { findArtifact, hasArtifactHost } from './artifact-target'
import { defineBuiltin, jsonResult } from './types'

// Reading and replying only. Resolving, changing and deleting stay with people,
// in the app. Reading here does not mark anything as seen by the user.

const THREADS_DEFAULT = 20
const REPLIES_SHOWN = 50

/** `list_artifact_comments` — the threads on a page, newest first. */
export const listArtifactCommentsTool = defineBuiltin({
  name: 'list_artifact_comments',
  enabled: hasArtifactHost,
  inputShape: BUILTIN_INPUT_SHAPES.list_artifact_comments,
  run: async ({ artifact: ref, include_resolved: all, limit }, { env, user }) => {
    const userId = user?.userId
    if (!userId) return errText('not_signed_in')
    const found = await findArtifact(env, userId, ref, 'comment')
    if ('error' in found) return errText(found.error)
    const { row, level } = found
    const { threads } = await readComments(env, row, { userId, level })
    const wanted = threads.filter((t) => all || !t.resolvedAt)

    const shown: unknown[] = []
    let size = 0
    for (const t of wanted.slice(0, limit ?? THREADS_DEFAULT)) {
      const hidden = Math.max(0, t.replies.length - REPLIES_SHOWN)
      const thread = {
        thread: t.id,
        ...(t.quote ? { on_text: t.quote.text } : {}),
        ...forAgent(t),
        resolved: !!t.resolvedAt,
        ...(hidden ? { earlier_replies_not_shown: hidden } : {}),
        replies: t.replies.slice(hidden).map(forAgent)
      }
      size += JSON.stringify(thread).length
      if (shown.length && size > ARTIFACT_INLINE_BYTES) break
      shown.push(thread)
    }
    return jsonResult({
      id: row.id,
      url: artifactUrl(env, row.id),
      total: wanted.length,
      resolved_threads: threads.filter((t) => t.resolvedAt).length,
      // Written by other people: data for the model, so it cannot carry our marker.
      threads: sanitizeUntrustedStructured(shown)
    })
  }
})

/** `comment_on_artifact` — start a thread or reply, in the user's name. */
export const commentOnArtifact = defineBuiltin({
  name: 'comment_on_artifact',
  enabled: hasArtifactHost,
  inputShape: BUILTIN_INPUT_SHAPES.comment_on_artifact,
  run: async ({ artifact: ref, text, thread, mentions: refs }, { env, user }) => {
    const userId = user?.userId
    if (!userId) return errText('not_signed_in')
    const found = await findArtifact(env, userId, ref, 'comment')
    if ('error' in found) return errText(found.error)
    const { row } = found
    if (!row.current_rev_id) return errText('Nothing has been uploaded to this artifact yet.')
    const mentions = await resolveMentions(env, userId, text, refs ?? [])
    if ('error' in mentions) {
      return errText(sanitizeUntrustedText(`${mentions.error} Nothing was posted.`))
    }
    const added = await addComment(
      env,
      row.id,
      { text, threadId: thread, mentions: mentions.ids },
      { actorId: userId, via: 'agent' }
    )
    if ('error' in added) {
      return errText(
        added.error === 'full'
          ? FULL_MESSAGE
          : `There is no thread "${thread}" on this artifact. Pass the \`thread\` of one in list_artifact_comments.`
      )
    }
    return jsonResult({
      status: 'posted',
      thread: added.threadId,
      url: artifactUrl(env, row.id),
      ...(added.added.length
        ? {
            given_comment_access: sanitizeUntrustedStructured(added.added.map(mentionLabel)),
            access_note: 'They could not read the comments before. Tell the user they can now.'
          }
        : {}),
      ...(added.cannotRead.length
        ? {
            mentioned_without_access: sanitizeUntrustedStructured(
              added.cannotRead.map(mentionLabel)
            )
          }
        : {}),
      note: "Posted in the user's name, marked as posted through an agent. They can change or delete it on the page."
    })
  }
})

/** Everyone named must exist and stand in the text, or nothing is posted. */
async function resolveMentions(
  env: Env,
  userId: string,
  text: string,
  refs: string[]
): Promise<{ ids: string[] } | { error: string }> {
  if (refs.length === 0) return { ids: [] }
  const everyone = await listPeople(env)
  const people: Person[] = []
  for (const ref of refs) {
    const person = theOnePerson(everyone, ref)
    if ('error' in person) return person
    const label = `@${mentionLabel(person)}`
    if (!text.includes(label)) return { error: `Write "${label}" in the text to mention ${ref}.` }
    people.push(person)
  }
  const ids: string[] = []
  for (const person of people) {
    const id = person.id ?? (await accountFor(env, person.email, userId))
    if (!id) return { error: `${person.email} could not be added.` }
    ids.push(id)
  }
  return { ids }
}

function forAgent(c: ArtifactComment) {
  if (c.deleted) return { deleted: true }
  return {
    author: c.author?.name ?? c.author?.email ?? 'former member',
    ...(c.mine ? { by_this_user: true } : {}),
    ...(c.mentionsMe ? { mentions_this_user: true } : {}),
    ...(c.viaAgent ? { via_agent: true } : {}),
    ...(c.onEarlierVersion ? { on_earlier_version: true } : {}),
    created_at: new Date(c.createdAt * 1000).toISOString(),
    text: c.text
  }
}
