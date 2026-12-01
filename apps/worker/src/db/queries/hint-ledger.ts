import type { Env } from '../../env'

/**
 * D1 queries for the stateless lane's first-result hint ledger
 * (`mcp_hint_ledger`, migration 0042).
 */

export interface HintKey {
  userId: string
  clientKey: string
  upstreamId: string
}

/**
 * Atomically claim the right to deliver the hint for this key. Returns true
 * when the caller should deliver it: there was no row, or the existing row is
 * older than the re-arm window (and is now stamped `nowSec`). Returns false
 * when a hint was delivered inside the window.
 *
 * One statement, so two concurrent first calls cannot both claim: the upsert
 * only RETURNs a row for the writer that actually inserted or advanced it.
 */
export async function claimHint(
  env: Env,
  key: HintKey,
  nowSec: number,
  rearmSeconds: number
): Promise<boolean> {
  const row = await env.DB.prepare(
    `INSERT INTO mcp_hint_ledger (user_id, client_key, upstream_id, hinted_at)
     VALUES (?1, ?2, ?3, ?4)
     ON CONFLICT(user_id, client_key, upstream_id) DO UPDATE
       SET hinted_at = excluded.hinted_at
       WHERE mcp_hint_ledger.hinted_at <= ?5
     RETURNING hinted_at`
  )
    .bind(key.userId, key.clientKey, key.upstreamId, nowSec, nowSec - rearmSeconds)
    .first<{ hinted_at: number }>()
  return row != null
}

/**
 * Mark the hint for these keys as delivered now, unconditionally. Used when
 * the client loaded an upstream's playbook through its own skill loader: the
 * result hint pointing at that playbook would only repeat it.
 */
export async function stampHints(env: Env, keys: HintKey[], nowSec: number): Promise<void> {
  if (keys.length === 0) return
  await env.DB.batch(
    keys.map((k) =>
      env.DB.prepare(
        `INSERT INTO mcp_hint_ledger (user_id, client_key, upstream_id, hinted_at)
         VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT(user_id, client_key, upstream_id) DO UPDATE
           SET hinted_at = excluded.hinted_at`
      ).bind(k.userId, k.clientKey, k.upstreamId, nowSec)
    )
  )
}

/**
 * Ledger row that records "this (user, client) lists skills through the MCP
 * Skills extension", stored under a reserved `upstream_id` no real upstream
 * can have. It lives in this ledger because it is the same kind of fact —
 * per-client memory that only shapes hinting, safe to lose, pruned by age —
 * and `hinted_at` is the last `skills/list`.
 */
export const SKILLS_CLIENT_MARK = '#skills-client'

/**
 * How long one `skills/list` keeps a client counted as skills-capable. Hosts
 * list on connect, so an active client renews this constantly; one that
 * stops (extension switched off, downgraded) falls back to the full hints.
 */
export const SKILLS_CLIENT_WINDOW_SECONDS = 14 * 24 * 60 * 60

export function noteSkillsClient(
  env: Env,
  who: { userId: string; clientKey: string },
  nowSec: number
): Promise<void> {
  return stampHints(env, [{ ...who, upstreamId: SKILLS_CLIENT_MARK }], nowSec)
}

export async function isSkillsClient(
  env: Env,
  who: { userId: string; clientKey: string },
  nowSec: number
): Promise<boolean> {
  const row = await env.DB.prepare(
    `SELECT 1 AS ok FROM mcp_hint_ledger
     WHERE user_id = ?1 AND client_key = ?2 AND upstream_id = ?3 AND hinted_at > ?4`
  )
    .bind(who.userId, who.clientKey, SKILLS_CLIENT_MARK, nowSec - SKILLS_CLIENT_WINDOW_SECONDS)
    .first<{ ok: number }>()
  return row != null
}

/** Nightly prune: drop ledger rows not touched for `daysToKeep` days. */
export async function pruneHintLedger(env: Env, daysToKeep: number): Promise<number> {
  const cutoff = Math.floor(Date.now() / 1000) - daysToKeep * 86400
  const res = await env.DB.prepare(`DELETE FROM mcp_hint_ledger WHERE hinted_at < ?1`)
    .bind(cutoff)
    .run()
  return res.meta.changes ?? 0
}
