import type { Env } from '../env'

/**
 * An absolute URL on this deployment's own public address, for showing to an
 * admin (e.g. the redirect URL an OAuth app must allow). Empty when the base
 * address is not configured, so a read never fails over a display value.
 */
export function publicUrl(env: Pick<Env, 'PUBLIC_BASE_URL'>, path: string): string {
  try {
    return new URL(path, env.PUBLIC_BASE_URL).toString()
  } catch {
    return ''
  }
}
