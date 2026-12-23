import { Hono } from 'hono'
import type { Env } from '../env'
import { requireUser, type AuthedVariables } from '../auth/middleware'
import { verifyCfAccessJwt } from '../auth/cf-access'
import { bumpLastSeen, setContactEmail, type UserRow } from '../db/queries/users'
import type { MeResponse, Role } from '@ctxlayer/shared'

export const meRoute = new Hono<{ Bindings: Env; Variables: AuthedVariables }>()

meRoute.use('*', requireUser)

meRoute.get('/', async (c) => {
  // requireUser's per-request lifecycle re-check already fetched (and
  // status-gated) the full row — read it instead of a second findById.
  const row = c.get('userRow')
  // Fire-and-forget last_seen update; tolerate transient D1 errors.
  c.executionCtx.waitUntil(
    bumpLastSeen(c.env, row.id).catch((err) => console.error('bumpLastSeen failed', err))
  )

  const token = c.req.header('cf-access-jwt-assertion')
  if (token && row.idp === 'access') {
    c.executionCtx.waitUntil(
      keepContactEmail(c.env, row, token).catch((err) =>
        console.error('keepContactEmail failed', err)
      )
    )
  }

  const body: MeResponse = {
    id: row.id,
    email: row.email,
    name: row.name,
    avatarUrl: row.avatar_url,
    role: row.role as Role,
    idp: row.idp,
    lastSeenAt: row.last_seen_at
  }
  return c.json(body)
})

/**
 * Our session outlives many sign-ins at Access, so the address it gives is looked at each
 * time the app opens and not only when a session starts.
 */
async function keepContactEmail(env: Env, row: UserRow, token: string): Promise<void> {
  const identity = await verifyCfAccessJwt(token, env)
  if (identity?.contactEmail && identity.sub === row.idp_sub) {
    await setContactEmail(env, row.id, identity.contactEmail)
  }
}
