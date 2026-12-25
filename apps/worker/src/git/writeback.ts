/**
 * Outbound write-back: turn an editor edit into a PR/MR against the
 * source's pinned branch.
 *
 * Two modes share one prelude (`setupWriteBack`):
 *   - `openWriteBackPr` — commit + open/refresh the PR via API, track it, and
 *     update the local baseline so RAG reflects the proposal.
 *   - `prepareWriteBackRedirect` — commit the branch only, then return the
 *     provider's New-PR deep-link so the user reviews + opens it in the
 *     provider UI. No PR tracking (we never see the resulting PR id) and no
 *     local-state mutation — minimal, honest side effects.
 *
 * Diff-churn control: normalise both the synced baseline (source.md) and the
 * edited markdown; if equal, it's a no-op. Authorship: the acting user's token
 * (write_strategy) when connected, else the shared org token (bot author).
 */

import type { Env } from '../env'
import {
  InvalidFrontmatterError,
  fenceFrontmatter,
  frontmatterSemanticallyEqual,
  splitFrontmatter,
  type CreatePullRequestResult
} from '@ctxlayer/shared'
import { getDocById, getDocForOkfExport, patchDoc } from '../db/queries/docs'
import {
  getDocGitOrigin,
  getGitSourceById,
  getOpenPrForDoc,
  insertGitPr,
  setDocGitSyncState,
  type GitDocOrigin,
  type GitPrRow,
  type GitSourceRow
} from '../db/queries/git-sources'
import { readSourceMarkdown, writeSourceMarkdown } from '../storage/docs-r2'
import { okfReattachForWriteBack } from '../docs/okf'
import { importedTitle } from '../docs/okf-import'
import { createGitProvider } from './provider'
import type { GitProviderClient, GitRepoConfig } from './provider-types'
import { resolveGitWriteToken } from './credentials'
import { normalizeMarkdown } from './markdown-normalize'
import { htmlRoundtripUnsafe } from './html-guard'

export type WriteBackOutcome =
  | { ok: true; result: CreatePullRequestResult }
  | { ok: false; status: number; error: string }

export type ReviewUrlOutcome =
  | { ok: true; result: { redirectUrl: string | null; branch: string | null } }
  | { ok: false; status: number; error: string }

type WriteBackSetup =
  | { kind: 'error'; status: number; error: string }
  | { kind: 'noop'; openPr: GitPrRow | null }
  | {
      kind: 'ready'
      provider: GitProviderClient
      origin: GitDocOrigin
      source: GitSourceRow
      normalized: string
      branchName: string
      openPr: GitPrRow | null
      base: string
      slug: string
      /** Set when the doc's title comes from the file and this edit changes it. */
      newTitle: string | null
    }

/**
 * Shared prelude: validate the git doc, diff against the synced baseline,
 * resolve the write token, and build the provider client + deterministic
 * branch name. Returns a discriminated result both write-back modes consume.
 */
async function setupWriteBack(
  env: Env,
  docId: string,
  input: { actorId: string; markdown: string }
): Promise<WriteBackSetup> {
  const doc = await getDocById(env, docId)
  if (!doc) return { kind: 'error', status: 404, error: 'not_found' }

  const origin = await getDocGitOrigin(env, docId)
  if (!origin) return { kind: 'error', status: 400, error: 'not_a_git_doc' }
  const source = await getGitSourceById(env, origin.git_source_id)
  if (!source) return { kind: 'error', status: 400, error: 'source_gone' }

  // Re-attach OKF frontmatter (rail edits applied, everything else as it
  // was) for docs imported WITH frontmatter, so the PR keeps the
  // block instead of stripping it. Plain docs pass through untouched. Both
  // sides of the diff then carry the same frontmatter shape, so a no-op
  // stays a no-op. The editor body never includes frontmatter.
  const baselineRaw = (await readSourceMarkdown(env, docId)) ?? ''
  let editedFull: string
  try {
    editedFull = await okfReattachForWriteBack(env, docId, input.markdown, {
      text: baselineRaw,
      path: origin.git_path
    })
  } catch (err) {
    if (!(err instanceof InvalidFrontmatterError)) throw err
    return { kind: 'error', status: 422, error: 'frontmatter_invalid' }
  }
  const normalized = normalizeFile(editedFull)
  const baseline = normalizeFile(baselineRaw)
  const openPr = await getOpenPrForDoc(env, docId)
  if (normalized === baseline) return { kind: 'noop', openPr }
  // B4: `emitFrontmatter` re-emits managed keys via `doc.set`, which
  // normalises quoting / flow-vs-block style, so the first write-back
  // after import can differ ONLY in frontmatter style. Compare the two
  // sides semantically: identical bodies + same parsed frontmatter data
  // ⇒ still a no-op, no pure-churn PR.
  const edited = splitFrontmatter(normalized)
  const base2 = splitFrontmatter(baseline)
  if (
    edited.body === base2.body &&
    frontmatterSemanticallyEqual(edited.raw, base2.raw)
  ) {
    return { kind: 'noop', openPr }
  }

  // B5: an import stores `okf_frontmatter = null` when the block exceeds
  // the size cap — indistinguishable from "never had frontmatter", so the
  // re-attach above emitted nothing and this write-back would silently
  // strip the whole OKF block from the repo file. Refuse, like html_unsafe.
  if (base2.raw !== null) {
    const okfRow = await getDocForOkfExport(env, docId)
    if (okfRow && okfRow.okf_frontmatter === null) {
      return { kind: 'error', status: 422, error: 'frontmatter_dropped' }
    }
  }

  // The source carries HTML the BlockNote round-trip drops (it's already gone
  // from the editor body), so committing this edit would silently delete it.
  // Refuse — the doc is edit-in-git-only. (No-ops above never reach here, so an
  // unchanged HTML doc isn't blocked.)
  if (htmlRoundtripUnsafe(baselineRaw)) {
    return { kind: 'error', status: 422, error: 'html_unsafe' }
  }

  const write = await resolveGitWriteToken(env, source, input.actorId)
  if (!write) return { kind: 'error', status: 400, error: 'no_write_token' }

  const provider = createGitProvider(repoConfig(source), write.token)
  // Deterministic per doc: a crash-retry regenerates the SAME branch, so the
  // provider finds + updates the existing PR instead of opening a duplicate.
  const branchName = openPr?.branch_name ?? stableBranchName(doc.slug, docId)
  const base = env.PUBLIC_BASE_URL.replace(/\/+$/, '')
  const title = importedTitle(normalized, origin.git_path)
  const followsFile = doc.title === importedTitle(baselineRaw, origin.git_path)
  return {
    kind: 'ready',
    provider,
    origin,
    source,
    normalized,
    branchName,
    openPr,
    base,
    slug: doc.slug,
    newTitle: followsFile && title !== doc.title ? title : null
  }
}

export async function openWriteBackPr(
  env: Env,
  docId: string,
  input: { actorId: string; markdown: string }
): Promise<WriteBackOutcome> {
  const s = await setupWriteBack(env, docId, input)
  if (s.kind === 'error') return { ok: false, status: s.status, error: s.error }
  if (s.kind === 'noop') {
    return {
      ok: true,
      result: {
        outcome: 'noop',
        pr: s.openPr
          ? { url: s.openPr.url, providerPrId: s.openPr.provider_pr_id, state: 'open' }
          : null
      }
    }
  }

  const { provider, origin, source, normalized, branchName, openPr, base } = s
  let opened: Awaited<ReturnType<typeof provider.openOrUpdatePullRequest>>
  try {
    opened = await provider.openOrUpdatePullRequest({
      baseRef: source.branch,
      headBranch: branchName,
      existingBranch: openPr?.branch_name,
      path: origin.git_path,
      content: normalized,
      commitMessage: `docs: update ${origin.git_path} via ctxlayer`,
      prTitle: `Update ${origin.git_path}`,
      prBody: `Proposed from ctxlayer.\n\nDoc: ${base}/app/docs/${docId}`
    })
  } catch (err) {
    // Never echo provider error text to the caller.
    console.error(`git-writeback: ${s.slug} -> ${err instanceof Error ? err.message : 'error'}`)
    return { ok: false, status: 502, error: 'git_write_failed' }
  }

  if (!openPr) {
    await insertGitPr(env, {
      gitSourceId: source.id,
      docId,
      branchName: opened.branchName,
      providerPrId: opened.providerPrId,
      url: opened.url,
      openedBy: input.actorId,
      baseCommitSha: origin.git_commit_sha
    })
  }

  // Reflect the proposed edit locally: source.md becomes the new diff baseline
  // (so re-saving identical content is a no-op) and RAG reindexes.
  await writeSourceMarkdown(env, docId, normalized)
  // A title taken from the H1 moves with it; left behind, it would look like
  // a rename and end up in the frontmatter of the next write-back.
  if (s.newTitle) await patchDoc(env, docId, { title: s.newTitle })
  await setDocGitSyncState(env, docId, 'pr_open')
  await env.DOC_REINDEX_QUEUE.send({
    docId,
    revisionId: origin.git_commit_sha ?? `pr:${opened.providerPrId}`,
    source: 'git'
  }).catch((e) => console.error('git-writeback reindex enqueue failed', e))

  return {
    ok: true,
    result: {
      outcome: openPr ? 'updated' : 'opened',
      pr: { url: opened.url, providerPrId: opened.providerPrId, state: 'open' }
    }
  }
}

/**
 * Commit the change onto the head branch, then return the provider's New-PR
 * deep-link for the user to review + open in the provider UI. We do NOT open
 * the PR (so there's no PR id to track) and do NOT mutate local state — the
 * only effect is the pushed branch. A no-op with an already-open PR returns
 * that PR's URL.
 */
export async function prepareWriteBackRedirect(
  env: Env,
  docId: string,
  input: { actorId: string; markdown: string }
): Promise<ReviewUrlOutcome> {
  const s = await setupWriteBack(env, docId, input)
  if (s.kind === 'error') return { ok: false, status: s.status, error: s.error }
  if (s.kind === 'noop') {
    return {
      ok: true,
      result: { redirectUrl: s.openPr?.url ?? null, branch: s.openPr?.branch_name ?? null }
    }
  }

  const { provider, origin, source, normalized, branchName, base } = s
  const title = `Update ${origin.git_path}`
  const body = `Proposed from ctxlayer.\n\nDoc: ${base}/app/docs/${docId}`
  try {
    await provider.commitChange({
      baseRef: source.branch,
      headBranch: branchName,
      existingBranch: s.openPr?.branch_name,
      path: origin.git_path,
      content: normalized,
      commitMessage: `docs: update ${origin.git_path} via ctxlayer`,
      prTitle: title,
      prBody: body
    })
  } catch (err) {
    console.error(`git-review-url: ${s.slug} -> ${err instanceof Error ? err.message : 'error'}`)
    return { ok: false, status: 502, error: 'git_write_failed' }
  }

  const redirectUrl = provider.newPrWebUrl({
    headBranch: branchName,
    baseRef: source.branch,
    title,
    body
  })
  return { ok: true, result: { redirectUrl, branch: branchName } }
}

/** Normalise the body only: the markdown rules would damage YAML text. */
function normalizeFile(text: string): string {
  const { raw, body } = splitFrontmatter(text.replace(/\r\n?/g, '\n'))
  if (raw === null) return normalizeMarkdown(text)
  return `${(fenceFrontmatter(raw) + normalizeMarkdown(body)).trimEnd()}\n`
}

function repoConfig(s: GitSourceRow): GitRepoConfig {
  return {
    provider: s.provider,
    baseUrl: s.base_url,
    owner: s.owner,
    project: s.project,
    repo: s.repo
  }
}

/**
 * Stable head-branch name for a doc's write-back PR. slug for reviewer
 * readability, an 8-char docId suffix for collision-freedom + stability
 * across slug renames. Deterministic so a crash-retry can't spawn a second
 * branch/PR (see call site).
 */
function stableBranchName(slug: string, docId: string): string {
  return `ctxlayer/doc-${slug}-${docId.slice(0, 8)}`
}
