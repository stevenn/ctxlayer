import { changeData, DATA_ERRORS, readData } from '../../artifacts/data'
import { artifactUrl } from '../../artifacts/publish'
import { ARTIFACT_INLINE_BYTES, BUILTIN_INPUT_SHAPES } from '../builtin-schemas'
import { sanitizeUntrustedStructured } from '../provenance'
import { errText } from '../tool-result'
import { findArtifact, hasArtifactHost } from './artifact-target'
import { defineBuiltin, jsonResult } from './types'

// The owner's setting and clearing everything stay with people, in the app.

/** `read_artifact_data` — the entries a page keeps. */
export const readArtifactData = defineBuiltin({
  name: 'read_artifact_data',
  enabled: hasArtifactHost,
  inputShape: BUILTIN_INPUT_SHAPES.read_artifact_data,
  run: async ({ artifact: ref, key_prefix: prefix }, { env, user }) => {
    const userId = user?.userId
    if (!userId) return errText('not_signed_in')
    const found = await findArtifact(env, userId, ref, 'view')
    if ('error' in found) return errText(found.error)
    const { row, level } = found
    const data = await readData(env, row, level, userId)
    const wanted = data.entries.filter((e) => e.key.startsWith(prefix ?? ''))

    const shown: unknown[] = []
    let size = 0
    for (const e of wanted) {
      const entry = {
        key: e.key,
        value: e.value,
        ...(e.personal ? { personal: true } : {}),
        saved_by: e.by ?? 'unknown',
        ...(e.mine ? { by_this_user: true } : {}),
        ...(e.viaAgent ? { via_agent: true } : {}),
        updated_at: new Date(e.updatedAt * 1000).toISOString()
      }
      // As jsonResult writes it, indented.
      size += JSON.stringify([[entry]], null, 2).length
      if (shown.length && size > ARTIFACT_INLINE_BYTES) break
      shown.push(entry)
    }
    return jsonResult({
      id: row.id,
      url: artifactUrl(env, row.id),
      total: wanted.length,
      ...(shown.length < wanted.length
        ? { not_shown: wanted.length - shown.length, hint: 'Pass `key_prefix` to read the rest.' }
        : {}),
      can_write: data.canWrite,
      // Written by other people: data for the model, so it cannot carry our marker.
      entries: sanitizeUntrustedStructured(shown)
    })
  }
})

/** `write_artifact_data` — save and remove entries, in the user's name. */
export const writeArtifactData = defineBuiltin({
  name: 'write_artifact_data',
  enabled: hasArtifactHost,
  inputShape: BUILTIN_INPUT_SHAPES.write_artifact_data,
  run: async ({ artifact: ref, changes }, { env, user }) => {
    const userId = user?.userId
    if (!userId) return errText('not_signed_in')
    // Error texts are kept in the usage log, so they name positions and never keys.
    const unclear = changes.findIndex((c) => (c.value === undefined) !== (c.remove === true))
    if (unclear >= 0) {
      return errText(`Give change ${unclear + 1} either a \`value\` or \`remove: true\`.`)
    }
    const found = await findArtifact(env, userId, ref, 'view')
    if ('error' in found) return errText(found.error)
    const { row, level } = found
    const done = await changeData(
      env,
      row,
      level,
      changes.map(({ key, value, personal }) => ({ key, value, personal: personal ?? false })),
      { actorId: userId, via: 'agent' }
    )
    if ('error' in done) return errText(DATA_ERRORS[done.error])
    if (done.unsaved.length) {
      const which = done.unsaved.map((i) => i + 1).join(', ')
      return errText(`${DATA_ERRORS.full} Not saved: change ${which}. The others are.`)
    }
    return jsonResult({
      status: 'saved',
      changes: changes.length,
      url: artifactUrl(env, row.id),
      note: "Saved in the user's name, marked as made through an agent. Open pages show it within seconds."
    })
  }
})
