#!/usr/bin/env bun
/**
 * Deploy (or upload a preview of) the Worker, injecting PUBLIC_BASE_URL from a
 * gitignored `.prod.vars` so the committed wrangler.toml stays a clean public
 * template. Usage:
 *
 *   bun scripts/deploy.mjs                         # wrangler deploy (base wrangler.toml)
 *   bun scripts/deploy.mjs --preview               # wrangler versions upload
 *   bun scripts/deploy.mjs --config wrangler.dev.toml
 *                                                  # per-host deploy (multi-tenant; pass
 *                                                  #   PUBLIC_BASE_URL=https://<host> in the env)
 *
 * `.prod.vars` holds NON-SECRET plaintext config only (deployment origin).
 * Real secrets (ENCRYPTION_KEY, IdP creds, …) go via `wrangler secret put`.
 */
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { dirname, join, resolve } from 'node:path'
import { artifactUrlFromToml, withAssetHsts, withFrameSrc } from './asset-headers.mjs'

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..')
const preview = process.argv.includes('--preview')
// Optional per-host config (multi-tenant). When set, passed to wrangler as
// `-c <path>` so the same GIT_SHA/BUILT_AT stamping covers every tenant.
const configIdx = process.argv.indexOf('--config')
const configPath = configIdx !== -1 ? process.argv[configIdx + 1] : null

// Parse a `.prod.vars` (KEY=VALUE lines, `#` comments). Returns {} if absent.
function loadProdVars() {
  const path = join(repoRoot, '.prod.vars')
  if (!existsSync(path)) return {}
  const out = {}
  for (const raw of readFileSync(path, 'utf8').split('\n')) {
    const line = raw.trim()
    if (!line || line.startsWith('#')) continue
    const eq = line.indexOf('=')
    if (eq > 0) out[line.slice(0, eq).trim()] = line.slice(eq + 1).trim()
  }
  return out
}

const fileVars = loadProdVars()
const publicBaseUrl = process.env.PUBLIC_BASE_URL || fileVars.PUBLIC_BASE_URL
// Personal-login allowlist for the BASE deploy only. Injected from `.prod.vars`
// (or the env) so the committed wrangler.toml stays a generic public template,
// exactly like PUBLIC_BASE_URL. Tenant (`--config`) deploys are intentionally
// excluded below: their allowlist is the per-host rendered [vars] (the ops
// registry), and a global value here would clobber it (e.g. wrongly enable a
// Google-only tenant's GitHub). Absent → the committed "" default stands.
const githubUsers = process.env.ALLOWED_GITHUB_USERS ?? fileVars.ALLOWED_GITHUB_USERS
// Admission policy for the BASE deploy (open_domain | request | invite). Like
// the allowlist above, injected from `.prod.vars`/env so the committed
// wrangler.toml default ("open_domain") stays generic. Tenant (`--config`)
// deploys carry their own [vars] value and are excluded below.
const accessPolicy = process.env.ACCESS_POLICY ?? fileVars.ACCESS_POLICY
// Skill publish policy for the BASE deploy (open | review), same injection.
const skillPublishPolicy = process.env.SKILL_PUBLISH_POLICY ?? fileVars.SKILL_PUBLISH_POLICY

// Sender of notification emails for the BASE deploy, same injection.
const emailFrom = process.env.EMAIL_FROM ?? fileVars.EMAIL_FROM

// Origin of the artifact host; '' = artifact hosting off. It drives the worker's
// var AND the SPA's `frame-src`, which must agree, so a tenant (`--config`)
// deploy reads it from the very config wrangler is about to use.
const configText = readFileSync(
  configPath ? resolve(configPath) : join(repoRoot, 'wrangler.toml'),
  'utf8'
)
const artifactOverride = process.env.ARTIFACT_PUBLIC_URL ?? fileVars.ARTIFACT_PUBLIC_URL
const artifactUrl = (!configPath && artifactOverride) || artifactUrlFromToml(configText)

// Public links to artifacts for the BASE deploy ('on' or off), same injection.
const artifactPublicLinks = process.env.ARTIFACT_PUBLIC_LINKS ?? fileVars.ARTIFACT_PUBLIC_LINKS

if (!publicBaseUrl || /YOUR-WORKER|example\.workers\.dev/.test(publicBaseUrl)) {
  console.error(
    '\n[deploy] PUBLIC_BASE_URL is not set.\n' +
      '  Create a gitignored .prod.vars at the repo root with your origin:\n' +
      '    PUBLIC_BASE_URL=https://<your-worker>.workers.dev\n' +
      '  (or export PUBLIC_BASE_URL=…). See README → Deploying ctxlayer.\n'
  )
  process.exit(1)
}

const sha = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: repoRoot })
  .toString()
  .trim()
const builtAt = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z')

const vars = [
  ['PUBLIC_BASE_URL', publicBaseUrl],
  ['GIT_SHA', sha],
  ['BUILT_AT', builtAt]
]
// Base deploy only — see githubUsers above. Tenant configs carry their own.
if (!configPath && githubUsers) vars.push(['ALLOWED_GITHUB_USERS', githubUsers])
if (!configPath && accessPolicy) vars.push(['ACCESS_POLICY', accessPolicy])
if (!configPath && skillPublishPolicy) vars.push(['SKILL_PUBLISH_POLICY', skillPublishPolicy])
if (!configPath && emailFrom) vars.push(['EMAIL_FROM', emailFrom])
if (!configPath && artifactUrl) vars.push(['ARTIFACT_PUBLIC_URL', artifactUrl])
if (!configPath && artifactPublicLinks) vars.push(['ARTIFACT_PUBLIC_LINKS', artifactPublicLinks])
const varArgs = vars.flatMap(([k, v]) => ['--var', `${k}:${v}`])
const configArgs = configPath ? ['-c', configPath] : []
const wranglerArgs = preview
  ? ['versions', 'upload', ...configArgs, ...varArgs]
  : ['deploy', ...configArgs, ...varArgs]

// Headers of the static-asset responses (the SPA shell + /assets/*, which
// bypass the worker): see asset-headers.mjs.
const headersPath = join(repoRoot, 'apps/web/dist/_headers')
if (existsSync(headersPath)) {
  const current = readFileSync(headersPath, 'utf8')
  writeFileSync(headersPath, withFrameSrc(withAssetHsts(current), artifactUrl))
  console.error(`[deploy] apps/web/dist/_headers: HSTS, frame-src ${artifactUrl || "'none'"}`)
}

console.error(`[deploy] PUBLIC_BASE_URL=${publicBaseUrl}`)
console.error(`[deploy] wrangler ${wranglerArgs.join(' ')}`)
// Run from the original cwd (apps/worker); wrangler resolves the root config
// + `[assets] directory` relative to wrangler.toml regardless of cwd.
execFileSync('bunx', ['wrangler', ...wranglerArgs], { stdio: 'inherit' })
