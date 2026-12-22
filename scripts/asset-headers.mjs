/**
 * Deploy-time edits to `apps/web/dist/_headers`, the headers Workers Assets
 * puts on the SPA shell. Used by deploy.mjs. Pure text functions, so they are
 * unit-tested (apps/worker/test/asset-headers.test.ts).
 *
 * One build is deployed to several hosts in a row, so both functions run on a
 * file an earlier deploy may already have edited.
 */

/**
 * HSTS for the static-asset responses, which bypass the worker. Injected here
 * rather than committed into `apps/web/public/_headers`, because an HSTS header
 * served by `wrangler dev` over https://localhost would pin the browser's whole
 * `localhost` to HTTPS and break other local dev servers. Matches the worker-side
 * value in apps/worker/src/util/security-headers.ts.
 */
export function withAssetHsts(headers) {
  if (/strict-transport-security/i.test(headers)) return headers
  // The file has a single `/*` rule (all paths); appending an indented header
  // line at EOF attaches it to that rule.
  const line = '  Strict-Transport-Security: max-age=31536000; includeSubDomains'
  return `${headers.replace(/\s*$/, '')}\n${line}\n`
}

/**
 * Set the CSP `frame-src` to this deployment's artifact host, or to 'none' when
 * it has none. REPLACES the value every time: skipping when one is present
 * would ship the previous deployment's host. Besides allowing the frame, this
 * directive is what stops an artifact navigating its frame to another site with
 * data in the URL.
 */
export function withFrameSrc(headers, artifactUrl) {
  const source = artifactUrl ? new URL(artifactUrl).origin : "'none'"
  let replaced = 0
  const out = headers.replace(/^(\s*Content-Security-Policy:.*?;\s*frame-src )[^;\n]*/gim, (_, head) => {
    replaced++
    return head + source
  })
  if (replaced !== 1) {
    throw new Error(`expected one frame-src directive in _headers, found ${replaced}`)
  }
  return out
}

/** `ARTIFACT_PUBLIC_URL` from a wrangler.toml's `[vars]`; '' when absent. */
export function artifactUrlFromToml(toml) {
  return toml.match(/^\s*ARTIFACT_PUBLIC_URL\s*=\s*"([^"]*)"/m)?.[1] ?? ''
}
