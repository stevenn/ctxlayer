import { bodyMessage, explain as explainBase } from '../../lib/explain'
import type { ApiError } from '../../lib/api/core'

const errorCode = (e: ApiError): string | undefined =>
  (e.body as { error?: string } | null | undefined)?.error

export function explain(err: unknown): string {
  return explainBase(err, {
    403: "You don't have permission to change this skill.",
    404: 'Not found.',
    // 409 is three different things on this screen: a taken slug on create,
    // frozen metadata under the review policy (the server explains), and a
    // lifecycle action that no longer applies to the skill's state.
    409: (e) => {
      const code = errorCode(e)
      if (code === 'slug_taken') return 'Slug already taken — pick another.'
      if (code === 'conflict') return 'That no longer applies — the skill changed. Reload and try again.'
      return bodyMessage(e) ?? 'Server rejected the request.'
    },
    400: (e) => bodyMessage(e) ?? 'Server rejected the request.'
  })
}
