import type { GitDiscoveryFailure, GitProvider, GitRepoRef } from '@ctxlayer/shared'

/** `owner/project/repo`, leaving out the parts a provider does not use. */
export function repoRefLabel(r: GitRepoRef): string {
  return [r.owner, r.project, r.repo].filter(Boolean).join('/')
}

export const repoRefKey = (r: GitRepoRef) => `${r.owner}\n${r.project}\n${r.repo}`.toLowerCase()

/** What the one account discovery is limited to is called, per provider. */
export const SCOPE_LABELS: Record<GitProvider, { label: string; placeholder: string }> = {
  github: { label: 'Owner or organization', placeholder: 'acme' },
  gitlab: { label: 'Group path', placeholder: 'acme/docs' },
  azure: { label: 'Organization, or organization/project', placeholder: 'acme/Platform' }
}

/** Why a connection could not be listed, in words an admin can act on. */
export function discoveryFailureText(reason: GitDiscoveryFailure, personal: boolean): string {
  switch (reason) {
    case 'no_credential':
      return personal
        ? 'You have not connected your own account here yet. Connect on the Sign-in tab, then try again.'
        : 'No shared token is set yet. Set one on the Sign-in tab, then try again.'
    case 'scope_required':
      return 'Azure DevOps lists repositories per organization. Fill in the organization first.'
    case 'auth_failed':
      return 'The provider refused the credential. It may have expired or been revoked.'
    case 'forbidden':
      return 'The credential is accepted but may not list repositories here: a missing permission, single sign-on that is not authorized, or an IP allow list.'
    case 'not_found':
      return 'That account was not found, or the credential cannot see it.'
    case 'unreachable':
      return 'The provider could not be reached.'
  }
}
