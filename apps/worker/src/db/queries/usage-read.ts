import type { Env } from '../../env'
import {
  USAGE_LANES,
  USAGE_RANGE_DAYS,
  localDayIndex,
  type UsageAsyncJobRow,
  type UsageAsyncSummary,
  type UsageLane,
  type UsageLaneStats,
  type UsageRange,
  type UsageTopTool,
  type UsageTopUpstream,
  type UsageTopUser
} from '@ctxlayer/shared'

/**
 * Read helpers for the usage dashboards. The totals and leaderboards read
 * `usage_rollups_daily` (cheap; one row per day×user×upstream×tool).
 * `usage_events` is reserved for forensic drill-downs within the
 * 30-day raw-retention window — and for a LANE-filtered view, because the
 * rollups carry no lane (see `rollupSource`).
 *
 * `userId` filter: required for `/api/usage` (callers see their own
 * rows only). Optional for `/api/admin/usage` (admins can scope to
 * any user or aggregate across the org).
 */

const SECONDS_PER_DAY = 86400

export interface UsageScope {
  // Midnight-UTC epoch lower bound (inclusive); null = all time.
  sinceDay: number | null
  userId?: string | null
  upstreamId?: string | null
  // Only calls served by this MCP lane (session-based vs stateless clients).
  // Null/absent = every call, including rows from before lane tracking.
  lane?: UsageLane | null
}

export interface DailyTotalRow {
  day: number
  calls: number
  reqTokens: number
  respTokens: number
  reqBytes: number
  respBytes: number
  errors: number
}

// The row shapes ARE the shared wire types — re-exported under the old
// local names so query-layer callers read naturally. Keeping local
// interface twins here is exactly the drift the shared schemas exist to
// prevent (2026-08 review §2, response-side pins).
export type TopToolRow = UsageTopTool
export type TopUpstreamRow = UsageTopUpstream
export type TopUserRow = UsageTopUser

export interface RecentErrorRow {
  ts: number
  tool: string
  upstreamId: string // '' = built-in / local
  upstreamSlug: string | null
  code: string
  message: string | null
  userId: string
  userEmail: string | null // null for a hard-deleted user
  lane: string | null // null for rows that predate lane tracking
  clientName: string | null
}

export interface ActiveUserRow {
  userId: string
  email: string | null
  name: string | null
  calls: number
  lastSeen: number // epoch seconds of the user's most recent call in the window
}

// Raw `usage_events` retains 30 days (the nightly prune). The drill-down
// can't reach further back than that even when the range dropdown asks
// for more, so we clamp the lower bound to the retention floor.
const RAW_RETENTION_DAYS = 30
const RECENT_ERRORS_LIMIT = 200
// Client rows returned across all lanes for the lanes panel (most calls first).
const LANE_CLIENTS_LIMIT = 40

/**
 * Lower-bound cutoff (UTC epoch, not necessarily day-aligned) for a named
 * range, evaluated in the viewer's timezone (`offsetSec` = seconds east of
 * UTC), or null for `all`. Ranges are inclusive of the viewer's current local
 * day. A UTC-day rollup is attributed to the local date its UTC-noon falls on,
 * so the window follows the viewer's calendar; sub-day precision isn't
 * recoverable from day rollups (see `rollupLocalDayIndex`).
 */
export function rangeCutoff(range: UsageRange, offsetSec: number): number | null {
  const days = USAGE_RANGE_DAYS[range]
  if (days == null) return null
  const todayIndex = localDayIndex(Math.floor(Date.now() / 1000), offsetSec)
  const cutoffIndex = todayIndex - (days - 1)
  // Include a rollup (UTC midnight `day`) iff its UTC-noon maps to a local date
  // >= cutoffIndex:  day + DAY/2 + offsetSec >= cutoffIndex*DAY.
  return cutoffIndex * SECONDS_PER_DAY - SECONDS_PER_DAY / 2 - offsetSec
}

const retentionFloor = (): number =>
  Math.floor(Date.now() / 1000) - RAW_RETENTION_DAYS * SECONDS_PER_DAY

/**
 * The table the totals + leaderboards aggregate over, for a scope.
 *
 * Unfiltered, that is `usage_rollups_daily`. The rollups have no lane column
 * (adding one means rebuilding their primary key and still leaves history
 * unattributed), so a lane-filtered view instead reads the raw events of
 * that lane, shaped row-for-row like a rollup: same UTC-day bucket, same ''
 * upstream sentinel, same error/timeout/truncation counting as the writer
 * (db/queries/usage.ts). The queries on top are identical either way, so
 * the two views cannot drift.
 *
 * Cost of the raw path: it only reaches back the 30-day raw retention,
 * whatever range is asked for. `binds` belong to the source and come first
 * (it precedes the WHERE in every query).
 */
function rollupSource(scope: UsageScope): { source: string; binds: unknown[] } {
  if (!scope.lane) return { source: 'usage_rollups_daily', binds: [] }
  return {
    source: `(SELECT (ts / ${SECONDS_PER_DAY}) * ${SECONDS_PER_DAY} AS day,
                    user_id,
                    COALESCE(upstream_id, '') AS upstream_id,
                    tool,
                    1 AS calls,
                    req_bytes, resp_bytes, req_tokens, resp_tokens,
                    (status <> 'ok')     AS errors,
                    (status = 'timeout') AS timeouts,
                    truncated            AS truncations
             FROM usage_events
             WHERE lane = ? AND ts >= ?)`,
    binds: [scope.lane, retentionFloor()]
  }
}

// Build the WHERE clause for a scope. `dayCol` is the (possibly
// table-qualified) day column for this query; the day filter is omitted
// entirely when `sinceDay` is null (the `all` range).
// `dayCol` is interpolated into identifier position (SQL identifiers can't be
// bound parameters). It is therefore constrained to the exact set the callers
// pass — all hardcoded literals today. The guard turns any future
// user-controlled value into a hard error instead of a SQL-injection vector,
// and keeps the parameterized `?` binds the only path user data ever takes.
const DAY_COLUMNS = new Set(['day', 'r.day', 'u.day'])

function whereFor(scope: UsageScope, dayCol: string): { where: string; binds: unknown[] } {
  if (!DAY_COLUMNS.has(dayCol)) throw new Error('whereFor: unrecognized day column')
  const where: string[] = []
  const binds: unknown[] = []
  if (scope.sinceDay != null) {
    where.push(`${dayCol} >= ?`)
    binds.push(scope.sinceDay)
  }
  if (scope.userId) {
    where.push(`user_id = ?`)
    binds.push(scope.userId)
  }
  if (scope.upstreamId != null) {
    where.push(`upstream_id = ?`)
    binds.push(scope.upstreamId)
  }
  return { where: where.length ? `WHERE ${where.join(' AND ')}` : '', binds }
}

export async function dailyTotals(env: Env, scope: UsageScope): Promise<DailyTotalRow[]> {
  const { where, binds: whereBinds } = whereFor(scope, 'day')
  const src = rollupSource(scope)
  const binds = [...src.binds, ...whereBinds]
  const sql = `
    SELECT day,
           SUM(calls)       AS calls,
           SUM(req_tokens)  AS req_tokens,
           SUM(resp_tokens) AS resp_tokens,
           SUM(req_bytes)   AS req_bytes,
           SUM(resp_bytes)  AS resp_bytes,
           SUM(errors)      AS errors
    FROM ${src.source}
    ${where}
    GROUP BY day
    ORDER BY day ASC
  `
  const { results } = await env.DB.prepare(sql)
    .bind(...binds)
    .all<{
      day: number
      calls: number
      req_tokens: number
      resp_tokens: number
      req_bytes: number
      resp_bytes: number
      errors: number
    }>()
  return (results ?? []).map((r) => ({
    day: r.day,
    calls: r.calls ?? 0,
    reqTokens: r.req_tokens ?? 0,
    respTokens: r.resp_tokens ?? 0,
    reqBytes: r.req_bytes ?? 0,
    respBytes: r.resp_bytes ?? 0,
    errors: r.errors ?? 0
  }))
}

export async function topTools(env: Env, scope: UsageScope, limit = 10): Promise<TopToolRow[]> {
  const { where, binds: whereBinds } = whereFor(scope, 'day')
  const src = rollupSource(scope)
  const binds = [...src.binds, ...whereBinds]
  const sql = `
    SELECT tool, upstream_id,
           SUM(calls)       AS calls,
           SUM(req_tokens)  AS req_tokens,
           SUM(resp_tokens) AS resp_tokens,
           SUM(errors)      AS errors,
           SUM(timeouts)    AS timeouts,
           SUM(truncations) AS truncations
    FROM ${src.source}
    ${where}
    GROUP BY tool, upstream_id
    ORDER BY calls DESC
    LIMIT ?
  `
  const { results } = await env.DB.prepare(sql)
    .bind(...binds, limit)
    .all<{
      tool: string
      upstream_id: string
      calls: number
      req_tokens: number
      resp_tokens: number
      errors: number
      timeouts: number
      truncations: number
    }>()
  return (results ?? []).map((r) => ({
    tool: r.tool,
    upstreamId: r.upstream_id ?? '',
    calls: r.calls ?? 0,
    reqTokens: r.req_tokens ?? 0,
    respTokens: r.resp_tokens ?? 0,
    errors: r.errors ?? 0,
    timeouts: r.timeouts ?? 0,
    truncations: r.truncations ?? 0
  }))
}

export async function topUpstreams(
  env: Env,
  scope: UsageScope,
  limit = 10
): Promise<TopUpstreamRow[]> {
  const { where, binds: whereBinds } = whereFor(scope, 'u.day')
  const src = rollupSource(scope)
  const binds = [...src.binds, ...whereBinds]
  const sql = `
    SELECT u.upstream_id,
           us.slug         AS upstream_slug,
           us.display_name AS upstream_name,
           SUM(u.calls)       AS calls,
           SUM(u.req_tokens)  AS req_tokens,
           SUM(u.resp_tokens) AS resp_tokens,
           SUM(u.errors)      AS errors,
           SUM(u.timeouts)    AS timeouts,
           SUM(u.truncations) AS truncations
    FROM ${src.source} u
    LEFT JOIN upstream_servers us ON us.id = u.upstream_id
    ${where}
    GROUP BY u.upstream_id, us.slug, us.display_name
    ORDER BY calls DESC
    LIMIT ?
  `
  const { results } = await env.DB.prepare(sql)
    .bind(...binds, limit)
    .all<{
      upstream_id: string
      upstream_slug: string | null
      upstream_name: string | null
      calls: number
      req_tokens: number
      resp_tokens: number
      errors: number
      timeouts: number
      truncations: number
    }>()
  return (results ?? []).map((r) => ({
    upstreamId: r.upstream_id ?? '',
    upstreamSlug: r.upstream_slug ?? null,
    upstreamName: r.upstream_name ?? null,
    calls: r.calls ?? 0,
    reqTokens: r.req_tokens ?? 0,
    respTokens: r.resp_tokens ?? 0,
    errors: r.errors ?? 0,
    timeouts: r.timeouts ?? 0,
    truncations: r.truncations ?? 0
  }))
}

export async function topUsers(env: Env, scope: UsageScope, limit = 10): Promise<TopUserRow[]> {
  // No userId filter — even when an admin passes one, it short-circuits
  // to a single-row "top user" which is exactly what the dashboard
  // wants for a drill-down summary.
  const { where, binds: whereBinds } = whereFor(scope, 'r.day')
  const src = rollupSource(scope)
  const binds = [...src.binds, ...whereBinds]
  const sql = `
    SELECT r.user_id,
           u.email AS email,
           SUM(r.calls)       AS calls,
           SUM(r.req_tokens)  AS req_tokens,
           SUM(r.resp_tokens) AS resp_tokens,
           SUM(r.errors)      AS errors
    FROM ${src.source} r
    LEFT JOIN users u ON u.id = r.user_id
    ${where}
    GROUP BY r.user_id, u.email
    ORDER BY calls DESC
    LIMIT ?
  `
  const { results } = await env.DB.prepare(sql)
    .bind(...binds, limit)
    .all<{
      user_id: string
      email: string | null
      calls: number
      req_tokens: number
      resp_tokens: number
      errors: number
    }>()
  return (results ?? []).map((r) => ({
    userId: r.user_id,
    email: r.email ?? null,
    calls: r.calls ?? 0,
    reqTokens: r.req_tokens ?? 0,
    respTokens: r.resp_tokens ?? 0,
    errors: r.errors ?? 0
  }))
}

/**
 * Recent individual failures (status <> 'ok') for the usage error table.
 * Unlike the leaderboards this reads the RAW `usage_events` rows so each
 * carries its classified code + scrubbed message; the lower bound is
 * clamped to the 30-day raw-retention floor regardless of the requested
 * range. Honours the same user / upstream scope filters as the rollup
 * reads. Most-recent first, capped. A code is synthesised for rows that
 * predate the error-detail columns so the wire shape stays non-null.
 */
export async function recentErrors(
  env: Env,
  scope: UsageScope,
  limit = RECENT_ERRORS_LIMIT
): Promise<RecentErrorRow[]> {
  const floor = retentionFloor()
  const since = scope.sinceDay == null ? floor : Math.max(scope.sinceDay, floor)
  const where: string[] = [`e.status <> 'ok'`, `e.ts >= ?`]
  const binds: unknown[] = [since]
  if (scope.userId) {
    where.push(`e.user_id = ?`)
    binds.push(scope.userId)
  }
  if (scope.upstreamId != null) {
    where.push(`e.upstream_id = ?`)
    binds.push(scope.upstreamId)
  }
  if (scope.lane) {
    where.push(`e.lane = ?`)
    binds.push(scope.lane)
  }
  const sql = `
    SELECT e.ts, e.tool, e.upstream_id, us.slug AS upstream_slug,
           e.error_code, e.error_message, e.user_id, u.email AS user_email,
           e.lane, e.client_name
    FROM usage_events e
    LEFT JOIN upstream_servers us ON us.id = e.upstream_id
    LEFT JOIN users u ON u.id = e.user_id
    WHERE ${where.join(' AND ')}
    ORDER BY e.ts DESC
    LIMIT ?
  `
  const { results } = await env.DB.prepare(sql)
    .bind(...binds, limit)
    .all<{
      ts: number
      tool: string
      upstream_id: string | null
      upstream_slug: string | null
      error_code: string | null
      error_message: string | null
      user_id: string
      user_email: string | null
      lane: string | null
      client_name: string | null
    }>()
  return (results ?? []).map((r) => {
    const upstreamId = r.upstream_id ?? ''
    return {
      ts: r.ts,
      tool: r.tool,
      upstreamId,
      upstreamSlug: r.upstream_slug ?? null,
      // Fallback for pre-0029 error rows: no stored class, so infer
      // local vs remote from whether an upstream was involved.
      code: r.error_code ?? (upstreamId ? 'upstream_error' : 'local_error'),
      message: r.error_message ?? null,
      userId: r.user_id,
      userEmail: r.user_email ?? null,
      lane: r.lane ?? null,
      clientName: r.client_name ?? null
    }
  })
}

const SECONDS_PER_HOUR = 3600
const ACTIVE_USERS_DEFAULT_SECONDS = 24 * SECONDS_PER_HOUR
const ACTIVE_USERS_MIN_SECONDS = SECONDS_PER_HOUR
// Raw `usage_events` retains 30 days; a longer window can't see further back.
const ACTIVE_USERS_MAX_SECONDS = RAW_RETENTION_DAYS * SECONDS_PER_DAY

/**
 * Parse an `active_users` look-back window (`<n>h` / `<n>d`) into seconds,
 * clamped to [1h, 30d]. `undefined` or an unparseable value (the zod regex
 * should have already rejected the latter) falls back to 24h.
 */
export function parseActiveUsersWindow(window: string | undefined): number {
  const m = window ? /^(\d+)([hd])$/.exec(window) : null
  if (!m) return ACTIVE_USERS_DEFAULT_SECONDS
  const secs = Number(m[1]) * (m[2] === 'd' ? SECONDS_PER_DAY : SECONDS_PER_HOUR)
  return Math.min(Math.max(secs, ACTIVE_USERS_MIN_SECONDS), ACTIVE_USERS_MAX_SECONDS)
}

/**
 * Distinct users active in the last `windowSeconds`, read from the raw
 * `usage_events` log (indexed on `ts`). One row per user with their call
 * count + most-recent-call time, most active first; `email`/`name` come from
 * a LEFT JOIN so a hard-deleted user still counts (as nulls). The distinct
 * active-user COUNT is the row count. Admin-only at the call site.
 */
export async function activeUsers(
  env: Env,
  windowSeconds: number
): Promise<{ since: number; count: number; users: ActiveUserRow[] }> {
  const since = Math.floor(Date.now() / 1000) - windowSeconds
  const sql = `
    SELECT e.user_id,
           u.email   AS email,
           u.name    AS name,
           COUNT(*)  AS calls,
           MAX(e.ts) AS last_seen
    FROM usage_events e
    LEFT JOIN users u ON u.id = e.user_id
    WHERE e.ts >= ?1
    GROUP BY e.user_id, u.email, u.name
    ORDER BY calls DESC, last_seen DESC
  `
  const { results } = await env.DB.prepare(sql)
    .bind(since)
    .all<{
      user_id: string
      email: string | null
      name: string | null
      calls: number
      last_seen: number
    }>()
  const users: ActiveUserRow[] = (results ?? []).map((r) => ({
    userId: r.user_id,
    email: r.email ?? null,
    name: r.name ?? null,
    calls: r.calls ?? 0,
    lastSeen: r.last_seen ?? 0
  }))
  return { since, count: users.length, users }
}

/**
 * Per-upstream rollup totals for the skill drafter's context bundle
 * (skills/draft-context-bundle.ts). `mangledTool` narrows to one tool when
 * non-null; otherwise sums across the whole upstream. `sinceDay` is an
 * epoch-day lower bound. Returns total calls + per-day counts (raw day
 * epochs; the caller formats them).
 */
export async function getUpstreamUsageRollup(
  env: Env,
  args: { userId: string; upstreamId: string; sinceDay: number; mangledTool: string | null }
): Promise<{ totalCalls: number; byDay: Array<{ day: number; calls: number }> }> {
  const totalRow = await env.DB.prepare(
    `SELECT COALESCE(SUM(calls), 0) AS calls
     FROM usage_rollups_daily
     WHERE user_id = ?1 AND upstream_id = ?2 AND day >= ?3
       AND (?4 IS NULL OR tool = ?4)`
  )
    .bind(args.userId, args.upstreamId, args.sinceDay, args.mangledTool)
    .first<{ calls: number }>()
  const totalCalls = totalRow?.calls ?? 0
  if (totalCalls === 0) return { totalCalls: 0, byDay: [] }

  const dayRows = await env.DB.prepare(
    `SELECT day, SUM(calls) AS calls
     FROM usage_rollups_daily
     WHERE user_id = ?1 AND upstream_id = ?2 AND day >= ?3
       AND (?4 IS NULL OR tool = ?4)
     GROUP BY day
     ORDER BY day ASC`
  )
    .bind(args.userId, args.upstreamId, args.sinceDay, args.mangledTool)
    .all<{ day: number; calls: number }>()
  return { totalCalls, byDay: dayRows.results ?? [] }
}

// `async_jobs` rows are kept 30 days (the nightly prune matches usage_events);
// only the heavy result_json blob is cleared earlier (after 1 day). So the
// metrics window here can look back the full 30 days like the other panels.
const ASYNC_RETENTION_DAYS = 30
const ASYNC_JOBS_LIMIT = 100

/**
 * Async submit→poll analytics for the admin usage dashboard (WI-6). Reads the
 * `async_jobs` table (NOT usage_events): a summary aggregate + the most-recent
 * jobs, both honouring the same user/upstream/time scope as the other panels
 * (clamped to the 30-day retention floor) — except `scope.lane`, which is
 * ignored: `async_jobs` does not record the lane. `durationMs` is a completed job's
 * background run time. Metrics read only lightweight columns, so the 1-day
 * result_json clear doesn't affect them.
 */
export async function asyncJobStats(
  env: Env,
  scope: UsageScope,
  limit = ASYNC_JOBS_LIMIT
): Promise<{ summary: UsageAsyncSummary; jobs: UsageAsyncJobRow[] }> {
  const floor = Math.floor(Date.now() / 1000) - ASYNC_RETENTION_DAYS * SECONDS_PER_DAY
  const since = scope.sinceDay == null ? floor : Math.max(scope.sinceDay, floor)
  const where: string[] = ['a.created_at >= ?']
  const binds: unknown[] = [since]
  if (scope.userId) {
    where.push('a.user_id = ?')
    binds.push(scope.userId)
  }
  if (scope.upstreamId != null) {
    where.push('a.upstream_id = ?')
    binds.push(scope.upstreamId)
  }
  const whereSql = where.join(' AND ')

  // Aggregate summary. SQLite treats boolean predicates as 0/1, so SUM(pred)
  // counts matches; AVG/MAX ignore the NULLs from non-done rows.
  const agg = await env.DB.prepare(
    `SELECT
       COUNT(*) AS total,
       SUM(a.status = 'done')    AS done,
       SUM(a.status = 'running') AS running,
       SUM(a.status = 'error')   AS error,
       SUM(a.status = 'error' AND a.error_code = 'timeout') AS timed_out,
       AVG(CASE WHEN a.status = 'done' AND a.completed_at IS NOT NULL
                THEN a.completed_at - a.created_at END) AS avg_dur_s,
       MAX(CASE WHEN a.status = 'done' AND a.completed_at IS NOT NULL
                THEN a.completed_at - a.created_at END) AS max_dur_s
     FROM async_jobs a
     WHERE ${whereSql}`
  )
    .bind(...binds)
    .first<{
      total: number
      done: number | null
      running: number | null
      error: number | null
      timed_out: number | null
      avg_dur_s: number | null
      max_dur_s: number | null
    }>()

  const summary: UsageAsyncSummary = {
    total: agg?.total ?? 0,
    done: agg?.done ?? 0,
    running: agg?.running ?? 0,
    error: agg?.error ?? 0,
    timedOut: agg?.timed_out ?? 0,
    avgDurationMs: agg?.avg_dur_s == null ? null : Math.round(agg.avg_dur_s * 1000),
    maxDurationMs: agg?.max_dur_s == null ? null : Math.round(agg.max_dur_s * 1000)
  }

  const { results } = await env.DB.prepare(
    `SELECT a.id, a.tool, a.upstream_id, us.slug AS upstream_slug,
            a.status, a.created_at, a.completed_at, a.error_code,
            a.user_id, u.email AS user_email
     FROM async_jobs a
     LEFT JOIN upstream_servers us ON us.id = a.upstream_id
     LEFT JOIN users u ON u.id = a.user_id
     WHERE ${whereSql}
     ORDER BY a.created_at DESC
     LIMIT ?`
  )
    .bind(...binds, limit)
    .all<{
      id: string
      tool: string
      upstream_id: string
      upstream_slug: string | null
      status: string
      created_at: number
      completed_at: number | null
      error_code: string | null
      user_id: string
      user_email: string | null
    }>()

  const jobs: UsageAsyncJobRow[] = (results ?? []).map((r) => ({
    id: r.id,
    tool: r.tool,
    upstreamId: r.upstream_id,
    upstreamSlug: r.upstream_slug ?? null,
    status: r.status,
    createdAt: r.created_at,
    completedAt: r.completed_at ?? null,
    durationMs: r.completed_at == null ? null : (r.completed_at - r.created_at) * 1000,
    errorCode: r.error_code ?? null,
    userId: r.user_id,
    userEmail: r.user_email ?? null
  }))

  return { summary, jobs }
}

/**
 * Per-lane health for the admin usage dashboard: how much traffic each MCP
 * lane (`session` / `stateless`, see migration 0041) carries, how it performs
 * and which clients are on it.
 *
 * Reads the RAW `usage_events` rows — lanes are not in the daily rollups, and
 * adding them there would mean rebuilding the rollup primary key — so the
 * lower bound is clamped to the 30-day raw-retention floor whatever the
 * requested range. Honours the same user / upstream / lane scope as the
 * other panels (a lane filter leaves just that lane's row). Rows from
 * before lane tracking group under a null lane.
 *
 * Percentiles are computed in SQL with a window rank per lane, so the rows
 * never leave D1; `p50`/`p95` are the nearest-rank values.
 */
export async function laneStats(env: Env, scope: UsageScope): Promise<UsageLaneStats[]> {
  const floor = retentionFloor()
  const since = scope.sinceDay == null ? floor : Math.max(scope.sinceDay, floor)
  const where: string[] = ['e.ts >= ?']
  const binds: unknown[] = [since]
  if (scope.userId) {
    where.push('e.user_id = ?')
    binds.push(scope.userId)
  }
  if (scope.upstreamId != null) {
    where.push('e.upstream_id = ?')
    binds.push(scope.upstreamId)
  }
  if (scope.lane) {
    where.push('e.lane = ?')
    binds.push(scope.lane)
  }
  const whereSql = where.join(' AND ')

  const [totals, clients, versions] = await Promise.all([
    env.DB.prepare(
      `WITH ranked AS (
         SELECT e.lane, e.latency_ms, e.status, e.user_id, e.ts,
                ROW_NUMBER() OVER (PARTITION BY e.lane ORDER BY e.latency_ms) AS rn,
                COUNT(*)     OVER (PARTITION BY e.lane) AS n
         FROM usage_events e
         WHERE ${whereSql}
       )
       SELECT lane,
              COUNT(*) AS calls,
              SUM(status <> 'ok') AS errors,
              SUM(status = 'timeout') AS timeouts,
              COUNT(DISTINCT user_id) AS users,
              MAX(ts) AS last_seen,
              MAX(CASE WHEN rn = MAX(1, (n + 1) / 2) THEN latency_ms END) AS p50,
              MAX(CASE WHEN rn = MAX(1, (n * 95 + 99) / 100) THEN latency_ms END) AS p95
       FROM ranked
       GROUP BY lane`
    )
      .bind(...binds)
      .all<{
        lane: string | null
        calls: number
        errors: number | null
        timeouts: number | null
        users: number
        last_seen: number | null
        p50: number | null
        p95: number | null
      }>(),
    env.DB.prepare(
      `SELECT e.lane, e.client_name, COUNT(*) AS calls,
              COUNT(DISTINCT e.user_id) AS users, MAX(e.ts) AS last_seen
       FROM usage_events e
       WHERE ${whereSql}
       GROUP BY e.lane, e.client_name
       ORDER BY calls DESC
       LIMIT ${LANE_CLIENTS_LIMIT}`
    )
      .bind(...binds)
      .all<{
        lane: string | null
        client_name: string | null
        calls: number
        users: number
        last_seen: number
      }>(),
    env.DB.prepare(
      `SELECT e.lane, e.protocol_version, COUNT(*) AS calls
       FROM usage_events e
       WHERE ${whereSql} AND e.protocol_version IS NOT NULL
       GROUP BY e.lane, e.protocol_version
       ORDER BY calls DESC`
    )
      .bind(...binds)
      .all<{ lane: string | null; protocol_version: string; calls: number }>()
  ])

  const isLane = (v: string | null): v is UsageLane =>
    v != null && (USAGE_LANES as readonly string[]).includes(v)
  return (totals.results ?? [])
    .map((t) => ({
      lane: isLane(t.lane) ? t.lane : null,
      calls: t.calls,
      errors: t.errors ?? 0,
      timeouts: t.timeouts ?? 0,
      users: t.users,
      p50LatencyMs: t.p50,
      p95LatencyMs: t.p95,
      lastSeen: t.last_seen,
      protocolVersions: (versions.results ?? [])
        .filter((v) => v.lane === t.lane)
        .map((v) => v.protocol_version),
      clients: (clients.results ?? [])
        .filter((c) => c.lane === t.lane)
        .map((c) => ({
          clientName: c.client_name,
          calls: c.calls,
          users: c.users,
          lastSeen: c.last_seen
        }))
    }))
    // Busiest lane first; on a tie, known lanes before the untracked bucket,
    // then by name — so the panel's row order never flickers between loads.
    .sort(
      (a, b) =>
        b.calls - a.calls ||
        Number(a.lane == null) - Number(b.lane == null) ||
        (a.lane ?? '').localeCompare(b.lane ?? '')
    )
}
