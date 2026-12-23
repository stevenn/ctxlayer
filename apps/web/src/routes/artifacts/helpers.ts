import { bodyMessage, explain as explainBase } from '../../lib/explain'

export function explain(err: unknown): string {
  return explainBase(err, {
    400: (e) => bodyMessage(e) ?? 'Server rejected the request.',
    403: 'You do not have the access this needs. The owner can give it to you.',
    404: 'This artifact does not exist, or it is not shared with you.',
    409: 'The owner changed in the meantime. Reload the page.'
  })
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`
  return `${(n / (1024 * 1024)).toFixed(1)} MB`
}

/** On an artifact's address: the comment thread to open. */
export const THREAD_PARAM = 'thread'
