import { artifactIdFrom, ARTIFACT_MAX_BYTES, clampTags, type DocTags } from '@ctxlayer/shared'
import { canReadArtifact } from '../../artifacts/artifact-access'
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
import { signUploadToken, UPLOAD_TOKEN_TTL_SECONDS } from '../../artifacts/upload-token'
import { signViewToken, VIEW_TOKEN_TTL_SECONDS } from '../../artifacts/view-token'
import { audit } from '../../audit/log'
import {
  getArtifactHead,
  listArtifactsVisibleTo,
  parseArtifactTags,
  patchArtifact,
  replaceArtifactTags,
  type ArtifactHead
} from '../../db/queries/artifacts'
import { newId } from '../../db/queries/util'
import type { Env } from '../../env'
import { readArtifactHtml } from '../../storage/artifacts-r2'
import { artifactHostUrl } from '../../util/artifact-host'
import { ARTIFACT_INLINE_BYTES, BUILTIN_INPUT_SHAPES } from '../builtin-schemas'
import { sanitizeUntrustedStructured, sanitizeUntrustedText } from '../provenance'
import { errText } from '../tool-result'
import { defineBuiltin, jsonResult } from './types'

// An agent acts with the caller's own rights as a plain member, never as an
// admin: it reads what they authored or what is shared, and changes only what
// they authored. Instructions injected into an admin's agent therefore cannot
// open or expose somebody else's private page. Admins do that in the app.

/** Tools exist only where there is a host to serve pages from. */
const enabled = (env: Env) => artifactHostUrl(env) !== null

type Lookup = { row: ArtifactHead } | { error: string }

async function findReadable(env: Env, userId: string, ref: string): Promise<Lookup> {
  const row = await getArtifactHead(env, artifactIdFrom(ref))
  if (!row || !canReadArtifact(row, userId, 'user')) return { error: `artifact not found: ${ref}` }
  return { row }
}

async function findOwned(env: Env, userId: string, ref: string): Promise<Lookup> {
  const found = await findReadable(env, userId, ref)
  if ('row' in found && found.row.created_by !== userId) {
    return { error: 'Only its author can change this artifact. Publish a new one instead.' }
  }
  return found
}

const audience = (visibility: ArtifactHead['visibility']) =>
  visibility === 'org'
    ? 'Everyone signed in to this organization can open it.'
    : 'Private: only the author can open it (and workspace admins).'

/** `publish_artifact` — a new page, or a new version of an existing one. */
export const publishArtifact = defineBuiltin({
  name: 'publish_artifact',
  enabled,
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
      const found = await findOwned(env, userId, ref)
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

    const visibility = row?.visibility ?? 'private'
    const common = { id, url: artifactUrl(env, id), visibility, audience: audience(visibility) }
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
  enabled,
  inputShape: BUILTIN_INPUT_SHAPES.share_artifact,
  run: async ({ artifact: ref, visibility }, { env, user }) => {
    const userId = user?.userId
    if (!userId) return errText('not_signed_in')
    const found = await findOwned(env, userId, ref)
    if ('error' in found) return errText(found.error)
    const { id, visibility: before } = found.row
    if (visibility !== before) {
      await patchArtifact(env, id, { visibility })
      await queueArtifactIndexing(env, id)
      await audit(env, {
        actorId: userId,
        action: visibility === 'org' ? 'artifact.share' : 'artifact.unshare',
        target: id,
        meta: { via: 'agent' }
      })
    }
    return jsonResult({
      id,
      url: artifactUrl(env, id),
      visibility,
      audience: audience(visibility),
      note: SHOW_URL_NOTE
    })
  }
})

const LIST_LIMIT_DEFAULT = 20

/** `list_artifacts` — the caller's own plus everything shared with the org. */
export const listArtifacts = defineBuiltin({
  name: 'list_artifacts',
  enabled,
  inputShape: BUILTIN_INPUT_SHAPES.list_artifacts,
  run: async ({ query, mine, limit }, { env, user }) => {
    const userId = user?.userId
    if (!userId) return errText('not_signed_in')
    const words = (query ?? '').toLowerCase().split(/\s+/).filter(Boolean)
    const matches = (await listArtifactsVisibleTo(env, userId, 'user'))
      .filter((row) => !mine || row.created_by === userId)
      .map((row) => ({
        id: row.id,
        title: row.title,
        description: row.description,
        tags: parseArtifactTags(row.tags_json).tags,
        author: row.created_by_name ?? row.created_by_email,
        mine: row.created_by === userId,
        visibility: row.visibility,
        updated_at: new Date(row.updated_at * 1000).toISOString(),
        url: artifactUrl(env, row.id)
      }))
      .filter((a) => {
        const text = [a.title, a.description, a.author ?? '', ...a.tags].join(' ').toLowerCase()
        return words.every((w) => text.includes(w))
      })
    const artifacts = matches.slice(0, limit ?? LIST_LIMIT_DEFAULT)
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
  enabled,
  inputShape: BUILTIN_INPUT_SHAPES.get_artifact,
  run: async ({ artifact: ref, format = 'text' }, { env, user }) => {
    const userId = user?.userId
    if (!userId) return errText('not_signed_in')
    const found = await findReadable(env, userId, ref)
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
