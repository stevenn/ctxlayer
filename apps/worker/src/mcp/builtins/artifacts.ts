import {
  ARTIFACT_MAX_BYTES,
  clampTags,
  type ArtifactGrantLevel,
  type DocTags
} from '@ctxlayer/shared'
import { listReadableArtifacts } from '../../artifacts/artifact-lookup'
import { commentCounts } from '../../artifacts/comments'
import { localFilesWarning } from '../../artifacts/local-files'
import { pageText } from '../../artifacts/page-text'
import {
  artifactUrl,
  publishNewArtifact,
  publishVersion,
  reserveArtifact,
  SHOW_URL_NOTE
} from '../../artifacts/publish'
import { queueArtifactIndexing } from '../../artifacts/search-index'
import { changeArtifactSharing } from '../../artifacts/sharing'
import { signUploadToken, UPLOAD_TOKEN_TTL_SECONDS } from '../../artifacts/upload-token'
import { signViewToken, VIEW_TOKEN_TTL_SECONDS } from '../../artifacts/view-token'
import {
  listArtifactGrants,
  type ArtifactGrantRow,
  type GrantChange
} from '../../db/queries/artifact-grants'
import {
  parseArtifactTags,
  patchArtifact,
  replaceArtifactTags,
  type ArtifactHead,
  type ArtifactRow
} from '../../db/queries/artifacts'
import { findTeamsByRef } from '../../db/queries/teams'
import { findById } from '../../db/queries/users'
import { newId } from '../../db/queries/util'
import type { Env } from '../../env'
import { accountFor, listPeople, matchPerson, searchPeople, type Person } from '../../people/find'
import { readArtifactHtml } from '../../storage/artifacts-r2'
import { artifactHostUrl } from '../../util/artifact-host'
import { ARTIFACT_INLINE_BYTES, BUILTIN_INPUT_SHAPES } from '../builtin-schemas'
import { sanitizeUntrustedStructured, sanitizeUntrustedText } from '../provenance'
import { errText } from '../tool-result'
import { findArtifact, hasArtifactHost } from './artifact-target'
import { defineBuiltin, jsonResult } from './types'

type Sharing = { visibility: ArtifactHead['visibility']; grants: ArtifactGrantRow[] }

/** Who can open it, in words. For its owner, who may know everyone it names. */
function audience({ visibility, grants }: Sharing): string {
  const named = grants.map((g) => {
    const who = g.kind === 'team' ? `team ${g.name}` : g.name ? `${g.name} <${g.email}>` : g.email
    return `${who} (can ${g.level})`
  })
  if (visibility === 'org') {
    const more = named.length ? ` Shared by name with: ${named.join(', ')}.` : ''
    return `Everyone signed in to this organization can open it.${more}`
  }
  return named.length
    ? `Not open to the whole organization. Besides the owner (and workspace admins), it is shared with: ${named.join(', ')}.`
    : 'Private: only the owner can open it (and workspace admins).'
}

/** `visibility` and `audience` for a result, in the words the caller may see. */
async function sharingFields(env: Env, row: ArtifactHead, userId: string) {
  const { visibility } = row
  if (row.created_by !== userId && visibility === 'private') {
    return { visibility, audience: 'Its owner, and the people and teams they shared it with.' }
  }
  const grants = row.created_by === userId ? await listArtifactGrants(env, row.id) : []
  // Names are other people's text: data for the model.
  return { visibility, audience: sanitizeUntrustedText(audience({ visibility, grants })) }
}

/** `publish_artifact` — a new page, or a new version of an existing one. */
export const publishArtifact = defineBuiltin({
  name: 'publish_artifact',
  enabled: hasArtifactHost,
  inputShape: BUILTIN_INPUT_SHAPES.publish_artifact,
  run: async ({ title, description, tags: tagList, artifact: ref, html }, { env, user }) => {
    const userId = user?.userId
    if (!userId) return errText('not_signed_in')
    const bytes = html === undefined ? null : new TextEncoder().encode(html)
    if (bytes && html?.trim() === '') return errText('`html` is empty.')
    if (bytes && bytes.byteLength > ARTIFACT_INLINE_BYTES) {
      return errText(
        `\`html\` is over ${ARTIFACT_INLINE_BYTES / 1024} KB. Omit it and upload the file instead.`
      )
    }
    const tags: DocTags | undefined = tagList && {
      teams: [],
      products: [],
      tags: clampTags(tagList)
    }

    let row: ArtifactHead | null = null
    if (ref) {
      const found = await findArtifact(env, userId, ref, 'edit')
      if ('error' in found) return errText(found.error)
      row = found.row
    }

    let id: string
    if (row) {
      id = row.id
      // The page first: if storing it fails, the details stay as they were.
      if (bytes) await publishVersion(env, row, { userId, bytes })
      await patchArtifact(env, id, { title, description })
      if (tags) await replaceArtifactTags(env, id, tags)
      if (title || description) await queueArtifactIndexing(env, id)
    } else {
      if (!title || !description) {
        return errText('A new artifact needs a `title` and a `description`.')
      }
      const details = { title, description, tags }
      id = bytes
        ? await publishNewArtifact(env, userId, details, bytes)
        : await reserveArtifact(env, userId, details)
    }

    const sharing = row
      ? await sharingFields(env, row, userId)
      : { visibility: 'private', audience: audience({ visibility: 'private', grants: [] }) }
    const common = { id, url: artifactUrl(env, id), ...sharing }
    if (bytes) {
      const warning = await localFilesWarning(bytes)
      return jsonResult({ status: 'published', ...common, ...warning, note: SHOW_URL_NOTE })
    }

    const { token } = await signUploadToken(
      { userId, artifactId: id, revisionId: newId() },
      env.SESSION_COOKIE_SECRET
    )
    const uploadUrl = `${artifactHostUrl(env)}/_artifact/upload/${token}`
    return jsonResult({
      status: 'awaiting_upload',
      ...common,
      upload_url: uploadUrl,
      upload_command: `curl -sS -T <file.html> '${uploadUrl}'`,
      note:
        'Not published yet. Upload the HTML file with upload_command; its reply says "published", ' +
        'and lists `missing_files` if the page needs files that are not in it. ' +
        'Then show the user `url` in your reply: in full, on its own line. ' +
        `The link works once, for ${UPLOAD_TOKEN_TTL_SECONDS / 60} minutes, up to ` +
        `${ARTIFACT_MAX_BYTES / 1024 / 1024} MB. Never show the upload link.`
    })
  }
})

/** `share_artifact` — separate from publishing, so a client can gate it alone. */
export const shareArtifact = defineBuiltin({
  name: 'share_artifact',
  enabled: hasArtifactHost,
  inputShape: BUILTIN_INPUT_SHAPES.share_artifact,
  run: async ({ artifact: ref, visibility, people, teams }, { env, user }) => {
    const userId = user?.userId
    if (!userId) return errText('not_signed_in')
    if (!visibility && !people?.length && !teams?.length) {
      return errText('Pass `visibility`, `people` or `teams`: nothing to change otherwise.')
    }
    const found = await findArtifact(env, userId, ref, 'owner')
    if ('error' in found) return errText(found.error)
    const { row } = found
    // Every name is resolved first, so that one mistake changes nothing.
    const named = await resolveNamed(env, userId, people ?? [], teams ?? [])
    if ('error' in named)
      return errText(sanitizeUntrustedText(`${named.error} Nothing was changed.`))
    await changeArtifactSharing(
      env,
      row,
      { visibility, grants: named.grants },
      { actorId: userId, via: 'agent' }
    )
    const after = { ...row, visibility: visibility ?? row.visibility }
    return jsonResult({
      id: row.id,
      url: artifactUrl(env, row.id),
      ...(await sharingFields(env, after, userId)),
      note: SHOW_URL_NOTE
    })
  }
})

type NamedLevel = ArtifactGrantLevel | 'none'

async function resolveNamed(
  env: Env,
  ownerId: string,
  people: { person: string; level: NamedLevel }[],
  teams: { team: string; level: NamedLevel }[]
): Promise<{ grants: GrantChange[] } | { error: string }> {
  const grants = new Map<string, GrantChange>()
  const add = (kind: GrantChange['kind'], id: string, level: NamedLevel) => {
    if (grants.has(`${kind}:${id}`)) return false
    grants.set(`${kind}:${id}`, { kind, id, level: level === 'none' ? null : level })
    return true
  }
  const everyone = people.length > 0 ? await listPeople(env) : []
  // No account yet: made last, once every name has turned out right.
  const newcomers = new Map<string, ArtifactGrantLevel>()
  for (const { person: ref, level } of people) {
    const matches = matchPerson(everyone, ref)
    const [person] = matches
    if (!person) return { error: notFoundText(everyone, ref) }
    if (matches.length > 1) {
      const emails = matches.map((p) => p.email).join(', ')
      return { error: `More than one person is called "${ref}": use an email address (${emails}).` }
    }
    if (person.id === null) {
      if (level === 'none') return { error: `${ref} has no access.` }
      if (newcomers.has(person.email)) return { error: `${ref} is listed twice.` }
      newcomers.set(person.email, level)
      continue
    }
    // Access can still be taken from an account that is no longer active.
    if (level !== 'none' && (await findById(env, person.id))?.status !== 'active') {
      return { error: `The account of ${ref} is not active.` }
    }
    if (person.id === ownerId) return { error: `${ref} owns this artifact.` }
    if (!add('user', person.id, level)) return { error: `${ref} is listed twice.` }
  }
  for (const { team: ref, level } of teams) {
    const matches = await findTeamsByRef(env, ref)
    const [team] = matches
    if (!team) return { error: `There is no team "${ref}".` }
    if (matches.length > 1) return { error: `More than one team is called "${ref}": use its slug.` }
    if (!add('team', team.id, level)) return { error: `Team "${ref}" is listed twice.` }
  }
  for (const [email, level] of newcomers) {
    const id = await accountFor(env, email, ownerId)
    if (!id) return { error: `${email} could not be added.` }
    add('user', id, level)
  }
  return { grants: [...grants.values()] }
}

/** Says who was probably meant, so that the user can be asked. */
function notFoundText(everyone: Person[], ref: string): string {
  const close = searchPeople(everyone, ref, 5).map((p) =>
    p.name ? `${p.name} <${p.email}>` : p.email
  )
  return close.length > 0
    ? `Nobody is called exactly "${ref}". Ask the user whether they mean: ${close.join(', ')}.`
    : `Nobody was found for "${ref}".`
}

const LIST_LIMIT_DEFAULT = 20

const ownerName = (row: ArtifactRow) => row.created_by_name ?? row.created_by_email

/** `list_artifacts` — the caller's own plus everything shared with them. */
export const listArtifacts = defineBuiltin({
  name: 'list_artifacts',
  enabled: hasArtifactHost,
  inputShape: BUILTIN_INPUT_SHAPES.list_artifacts,
  run: async ({ query, mine, limit }, { env, user }) => {
    const userId = user?.userId
    if (!userId) return errText('not_signed_in')
    const words = (query ?? '').toLowerCase().split(/\s+/).filter(Boolean)
    const matches = (await listReadableArtifacts(env, userId, 'user')).filter((row) => {
      if (mine && row.created_by !== userId) return false
      const { tags } = parseArtifactTags(row.tags_json)
      const text = [row.title, row.description, ownerName(row) ?? '', ...tags]
        .join(' ')
        .toLowerCase()
      return words.every((w) => text.includes(w))
    })
    const page = matches.slice(0, limit ?? LIST_LIMIT_DEFAULT)
    const countsOf = await commentCounts(env, userId, page)
    const artifacts = page.map((row) => {
      const counts = countsOf(row.id)
      return {
        id: row.id,
        title: row.title,
        description: row.description,
        tags: parseArtifactTags(row.tags_json).tags,
        owner: ownerName(row),
        mine: row.created_by === userId,
        level: row.level,
        visibility: row.visibility,
        ...(counts ? { open_threads: counts.open, new_comments: counts.new } : {}),
        updated_at: new Date(row.updated_at * 1000).toISOString(),
        url: artifactUrl(env, row.id)
      }
    })
    // Written by other people: data for the model, so it cannot carry our marker.
    return jsonResult({
      total: matches.length,
      artifacts: sanitizeUntrustedStructured(artifacts)
    })
  }
})

/** `get_artifact` — a page's text, its source, or a link to download it. */
export const getArtifact = defineBuiltin({
  name: 'get_artifact',
  enabled: hasArtifactHost,
  inputShape: BUILTIN_INPUT_SHAPES.get_artifact,
  run: async ({ artifact: ref, format = 'text' }, { env, user }) => {
    const userId = user?.userId
    if (!userId) return errText('not_signed_in')
    const found = await findArtifact(env, userId, ref, 'view')
    if ('error' in found) return errText(found.error)
    const { id, title, description, current_rev_id: revisionId } = found.row
    if (!revisionId) return errText('Nothing has been uploaded to this artifact yet.')

    if (format === 'download_url') {
      const { token } = await signViewToken(
        { artifactId: id, revisionId },
        env.SESSION_COOKIE_SECRET
      )
      return jsonResult({
        id,
        download_url: `${artifactHostUrl(env)}/_artifact/view/${token}`,
        note: `Works for ${VIEW_TOKEN_TTL_SECONDS} seconds. Not a link to share; that is ${artifactUrl(env, id)}.`
      })
    }

    const bytes = await readArtifactHtml(env, id, revisionId)
    if (!bytes) return errText('The page could not be read.')
    if (format === 'html') {
      if (bytes.byteLength > ARTIFACT_INLINE_BYTES) {
        return errText('This page is too large to return here. Use `format: "download_url"`.')
      }
      const source = sanitizeUntrustedText(new TextDecoder().decode(bytes))
      return { content: [{ type: 'text', text: source }] }
    }
    const text = await pageText(bytes)
    const shown = text.slice(0, ARTIFACT_INLINE_BYTES)
    const body = [
      `# ${title}`,
      `${description}\n${artifactUrl(env, id)}`,
      shown || '_No text in the HTML. The page may be drawn by its scripts; use `format: "html"`._',
      ...(shown.length < text.length ? ['_Cut off here._'] : [])
    ].join('\n\n')
    return { content: [{ type: 'text', text: sanitizeUntrustedText(body) }] }
  }
})
