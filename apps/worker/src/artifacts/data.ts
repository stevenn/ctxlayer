/**
 * The shared data of a page, for the REST routes and the agent tools: who may
 * change it, the entries as one person sees them, and the limits
 * (docs/plan/Q-artifact-comments-and-data.md, phase 4).
 *
 * The level given here is always the one the person has as a plain member. In the
 * app too: the page's own script acts here, and an admin who opens a page must not
 * lend it their rights.
 *
 * Keys, values and names are what other people wrote. A path that returns them to
 * an agent must run them through the gate in mcp/provenance.ts.
 */

import {
  ARTIFACT_DATA_CHANGES_PER_MINUTE,
  ARTIFACT_DATA_MAX_BYTES,
  ARTIFACT_DATA_MAX_DEPTH,
  ARTIFACT_DATA_MAX_ENTRIES,
  ARTIFACT_DATA_MAX_PERSONAL,
  type ArtifactData,
  type ArtifactDataError,
  type ArtifactLevel,
  type ChangeArtifactDataRequest
} from '@ctxlayer/shared'
import { audit } from '../audit/log'
import {
  changeArtifactData,
  clearArtifactData,
  listArtifactData,
  setArtifactDataOpen,
  takeArtifactDataChanges
} from '../db/queries/artifact-data'
import type { Env } from '../env'
import { atLeast } from './artifact-access'

export interface DataArtifact {
  id: string
  data_open: number
  data_version: number
}
type By = { actorId: string; via: 'app' | 'agent' }

export const canChangeData = (artifact: { data_open: number }, level: ArtifactLevel): boolean =>
  atLeast(level, artifact.data_open ? 'view' : 'comment')

/** Differs when what this person gets from `readData` does. */
export const dataVersion = (artifact: DataArtifact, level: ArtifactLevel): string =>
  `${artifact.data_version}.${canChangeData(artifact, level) ? 1 : 0}`

export async function readData(
  env: Env,
  artifact: DataArtifact,
  level: ArtifactLevel,
  userId: string
): Promise<ArtifactData> {
  const rows = await listArtifactData(env, artifact.id)
  return {
    entries: rows.map((r) => ({
      key: r.key,
      value: JSON.parse(r.value) as unknown,
      personal: r.person !== '',
      mine: (r.person || r.author_id) === userId,
      by: publicName(r.author_name),
      viaAgent: r.via === 'agent',
      updatedAt: r.updated_at
    })),
    canWrite: canChangeData(artifact, level),
    version: dataVersion(artifact, level)
  }
}

// The page's script gets this. Some accounts have their address for a name.
const publicName = (name: string | null) => (name && !name.includes('@') ? name : null)

export const DATA_ERRORS: Record<ArtifactDataError, string> = {
  not_allowed: 'This person can see the data of this page but not change it.',
  too_large: `One value can be at most ${ARTIFACT_DATA_MAX_BYTES / 1024} KB as JSON, and ${ARTIFACT_DATA_MAX_DEPTH} levels deep.`,
  full: `No room for more entries: a page holds ${ARTIFACT_DATA_MAX_ENTRIES}, and ${ARTIFACT_DATA_MAX_PERSONAL} personal ones of each person.`,
  rate_limited: `At most ${ARTIFACT_DATA_CHANGES_PER_MINUTE} changes a minute. Try again in a minute.`
}

/**
 * Save and remove entries, each as this person. `unsaved` holds the positions of
 * those for which there was no room; the other changes are made.
 */
export async function changeData(
  env: Env,
  artifact: DataArtifact,
  level: ArtifactLevel,
  changes: ChangeArtifactDataRequest[],
  by: By
): Promise<{ unsaved: number[] } | { error: ArtifactDataError }> {
  if (!canChangeData(artifact, level)) return { error: 'not_allowed' }
  const rows = changes.map((c) => ({
    key: c.key,
    person: c.personal ? by.actorId : '',
    value: c.value === undefined ? null : JSON.stringify(c.value)
  }))
  const size = (json: string | null) => (json ? new TextEncoder().encode(json).byteLength : 0)
  if (rows.some((r) => size(r.value) > ARTIFACT_DATA_MAX_BYTES)) return { error: 'too_large' }
  // Only now: a value this small cannot be too deep to walk.
  if (changes.some((c) => depth(c.value) > ARTIFACT_DATA_MAX_DEPTH)) return { error: 'too_large' }
  if (!(await takeArtifactDataChanges(env, artifact.id, by.actorId, rows.length))) {
    return { error: 'rate_limited' }
  }
  const unsaved = await changeArtifactData(env, artifact.id, rows, by)
  // On the page, the entry itself says who saved it.
  if (by.via === 'agent') {
    await log(env, 'artifact.data_change', artifact.id, by, { changes: rows.length })
  }
  return { unsaved }
}

// Indented, as agents get it, a deep value grows far beyond its own size.
const depth = (value: unknown): number =>
  value !== null && typeof value === 'object'
    ? 1 + Math.max(0, ...Object.values(value).map(depth))
    : 0

export async function clearData(env: Env, artifactId: string, by: By): Promise<void> {
  await clearArtifactData(env, artifactId)
  await log(env, 'artifact.data_clear', artifactId, by)
}

export async function openData(env: Env, artifactId: string, open: boolean, by: By): Promise<void> {
  await setArtifactDataOpen(env, artifactId, open)
  await log(env, 'artifact.data_access', artifactId, by, { open })
}

// Never keys or values: the audit log outlives them.
const log = (env: Env, action: string, target: string, by: By, meta?: Record<string, unknown>) =>
  audit(env, { actorId: by.actorId, action, target, meta: { via: by.via, ...meta } })
