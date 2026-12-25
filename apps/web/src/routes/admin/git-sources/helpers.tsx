import type { AdminGitSourceRow, GitCredStrategy, GitSyncInterval } from '@ctxlayer/shared'
import { explain as explainBase } from '../../../lib/explain'

// Canonical admin micro-components live in components/admin-bits; re-exported
// here so the sibling section files keep their local import path.
export { Section } from '../../../components/admin-bits'

export const STRATEGY_OPTIONS: { value: GitCredStrategy; label: string }[] = [
  { value: 'shared_bearer', label: 'One shared token for everyone' },
  { value: 'user_bearer', label: 'Each person pastes their own token' },
  { value: 'user_oauth', label: 'Each person signs in at the provider' }
]

export const INTERVAL_OPTIONS: { value: GitSyncInterval; label: string }[] = [
  { value: 'hourly', label: 'Hourly' },
  { value: '6x_daily', label: '6× daily' },
  { value: '2x_daily', label: '2× daily' },
  { value: 'daily', label: 'Daily' },
  { value: 'weekly', label: 'Weekly' }
]

export const PROVIDER_LABELS: Record<AdminGitSourceRow['provider'], string> = {
  github: 'GitHub',
  gitlab: 'GitLab',
  azure: 'Azure DevOps'
}

export function strategyLabel(s: GitCredStrategy): string {
  return STRATEGY_OPTIONS.find((o) => o.value === s)?.label ?? s
}

export function repoLabel(g: AdminGitSourceRow): string {
  return g.owner ? `${g.owner}/${g.repo}` : g.repo
}

export function explain(err: unknown): string {
  return explainBase(err, {
    403: 'Admin permission required.',
    409: 'That slug is already taken.',
    400: (e) => {
      const body = e.body as { error?: string } | null
      return body?.error ? `Rejected: ${body.error}` : 'Server rejected the request.'
    }
  })
}
