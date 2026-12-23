/**
 * Colleagues, for every signed-in user: sharing is not an admin task. Also those who
 * have no account here yet (people/find.ts). With `q`, who matches it; without, all
 * of them, for the app to suggest from while someone types. POST gives such a person
 * an account, so that they can be picked like anyone else.
 */

import { Hono } from 'hono'
import {
  AddPersonRequest,
  searchPeople,
  type AddPersonResponse,
  type UserSearchResult
} from '@ctxlayer/shared'
import type { Env } from '../env'
import { requireUser, type AuthedVariables } from '../auth/middleware'
import { requireCsrf } from '../auth/csrf'
import { accountFor, listPeople } from '../people/find'
import { notFound, parseJsonBody } from './respond'

const MAX_RESULTS = 10
const MIN_QUERY = 2

export const usersRoute = new Hono<{ Bindings: Env; Variables: AuthedVariables }>()

usersRoute.use('*', requireUser)
usersRoute.use('*', requireCsrf)

usersRoute.get('/', async (c) => {
  const q = c.req.query('q')
  if (q === undefined) return c.json((await listPeople(c.env)) satisfies UserSearchResult)
  const query = q.trim()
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
