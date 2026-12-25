import { useEffect, useState } from 'react'

export type OAuthFlash = { kind: 'ok' | 'err'; message: string }

/**
 * Surfaces the flash params the upstream-OAuth callback bounces back on the
 * URL — `?oauth_connected=<slug>` or `?oauth_error=<code>&desc=<…>` — as a
 * dismissable banner, then scrubs them via replaceState so a reload doesn't
 * re-show the banner.
 */
export function useOAuthFlashBanner(
  // The git flow flashes `git_oauth_connected` / `git_oauth_error`.
  prefix: 'oauth' | 'git_oauth' = 'oauth'
): { banner: OAuthFlash | null; clear: () => void } {
  const [banner, setBanner] = useState<OAuthFlash | null>(null)

  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    const connected = params.get(`${prefix}_connected`)
    const errCode = params.get(`${prefix}_error`)
    if (connected) {
      setBanner({ kind: 'ok', message: `Connected ${connected}.` })
    } else if (errCode) {
      const desc = params.get('desc') ?? ''
      setBanner({
        kind: 'err',
        message:
          errCode === 'authorization_server_changed'
            ? `This server now points to a different sign-in service than the one that was approved. An admin has to check and approve it first${desc ? ` (${desc})` : ''}.`
            : `OAuth failed: ${errCode}${desc ? ` — ${desc}` : ''}`
      })
    }
    if (connected || errCode) {
      params.delete(`${prefix}_connected`)
      params.delete(`${prefix}_error`)
      params.delete('desc')
      const qs = params.toString()
      window.history.replaceState({}, '', `${window.location.pathname}${qs ? `?${qs}` : ''}`)
    }
  }, [prefix])

  return { banner, clear: () => setBanner(null) }
}
