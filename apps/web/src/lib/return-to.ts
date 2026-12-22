/**
 * Where to go after signing in. Only artifact addresses are carried: they are
 * the links people open from outside the app. Anything else is ignored, so a
 * crafted sign-in link cannot send someone elsewhere.
 */

const PARAM = 'return_to'
const ALLOWED = /^\/a\/[\w-]+$/

export const signInPath = (returnTo: string): string =>
  `/sign-in?${new URLSearchParams({ [PARAM]: returnTo })}`

export function readReturnTo(params: URLSearchParams): string | null {
  const value = params.get(PARAM)
  return value && ALLOWED.test(value) ? value : null
}
