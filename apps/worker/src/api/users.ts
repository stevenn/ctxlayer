/**
 * People search for every signed-in user: sharing is not an admin task. Finds
 * colleagues by name or email address, also those who have no account here yet
 * (people/find.ts). POST gives such a person an account, so that they can be
 * picked like anyone else.
 */

import { Hono } from 'hono'
import { AddPersonRequest, type AddPersonResponse, type UserSearchResult } from '@ctxlayer/shared'
import type { Env } from '../env'
import { requireUser, type AuthedVariables } from '../auth/middleware'
import { requireCsrf } from '../auth/csrf'
import { accountFor, listPeople, searchPeople } from '../people/find'
import { notFound, parseJsonBody } from './respond'

const MAX_RESULTS = 10
const MIN_QUERY = 2

export const usersRoute = new Hono<{ Bindings: Env; Variables: AuthedVariables }>()

usersRoute.use('*', requireUser)
usersRoute.use('*', requireCsrf)

usersRoute.get('/', async (c) => {
  // `email` is what app tabs opened before the last release still send.
  const query = (c.req.query('q') ?? c.req.query('email') ?? '').trim()
  if (query.length < MIN_QUERY) return c.json([] satisfies UserSearchResult)
  const body: UserSearchResult = searchPeople(await listPeople(c.env), query, MAX_RESULTS)
  return c.json(body)
})

usersRoute.post('/', async (c) => {
  const parsed = await parseJsonBody(c, AddPersonRequest)
  if (!parsed.ok) return parsed.res
  const id = await accountFor(c.env, parsed.data.email, c.get('user').userId)
  return id ? c.json({ id } satisfies AddPersonResponse) : notFound(c)
})
