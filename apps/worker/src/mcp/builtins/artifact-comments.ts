import type { ArtifactComment } from '@ctxlayer/shared'
import { addComment, FULL_MESSAGE, readComments } from '../../artifacts/comments'
import { artifactUrl } from '../../artifacts/publish'
import { ARTIFACT_INLINE_BYTES, BUILTIN_INPUT_SHAPES } from '../builtin-schemas'
import { sanitizeUntrustedStructured } from '../provenance'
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
  run: async ({ artifact: ref, text, thread }, { env, user }) => {
    const userId = user?.userId
    if (!userId) return errText('not_signed_in')
    const found = await findArtifact(env, userId, ref, 'comment')
    if ('error' in found) return errText(found.error)
    const { row } = found
    if (!row.current_rev_id) return errText('Nothing has been uploaded to this artifact yet.')
    const added = await addComment(
      env,
      row.id,
      { text, threadId: thread },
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
      note: "Posted in the user's name, marked as posted through an agent. They can change or delete it on the page."
    })
  }
})

function forAgent(c: ArtifactComment) {
  if (c.deleted) return { deleted: true }
  return {
    author: c.author?.name ?? c.author?.email ?? 'former member',
    ...(c.mine ? { by_this_user: true } : {}),
    ...(c.viaAgent ? { via_agent: true } : {}),
    ...(c.onEarlierVersion ? { on_earlier_version: true } : {}),
    created_at: new Date(c.createdAt * 1000).toISOString(),
    text: c.text
  }
}
