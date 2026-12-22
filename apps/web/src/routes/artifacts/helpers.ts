import { bodyMessage, explain as explainBase } from '../../lib/explain'

export function explain(err: unknown): string {
  return explainBase(err, {
    400: (e) => bodyMessage(e) ?? 'Server rejected the request.',
    403: 'Only the author or an admin can change this artifact.',
    404: 'This artifact does not exist, or it is private to its author.'
  })
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`
  return `${(n / (1024 * 1024)).toFixed(1)} MB`
}
