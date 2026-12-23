import { z } from 'zod'

// Shared data of an artifact: small entries that everyone who opens the page sees
// (docs/plan/Q-artifact-comments-and-data.md, phase 4).

export const ARTIFACT_DATA_MAX_ENTRIES = 1000
/** Of those, the personal ones of one person. */
export const ARTIFACT_DATA_MAX_PERSONAL = 100
/** One value as JSON, in bytes. */
export const ARTIFACT_DATA_MAX_BYTES = 4096
/** Arrays and objects in each other, in one value. */
export const ARTIFACT_DATA_MAX_DEPTH = 32
export const ARTIFACT_DATA_MAX_KEY = 100
/** Per person and artifact. */
export const ARTIFACT_DATA_CHANGES_PER_MINUTE = 60

export const ArtifactDataKey = z.string().min(1).max(ARTIFACT_DATA_MAX_KEY)

export const ArtifactDataEntry = z.object({
  key: z.string(),
  value: z.unknown(),
  // One value per person, which only that person can change.
  personal: z.boolean(),
  // Personal: the caller's. Shared: last saved by the caller.
  mine: z.boolean(),
  // The name of who saved it. Never an email address: the page's script gets this.
  by: z.string().nullable(),
  viaAgent: z.boolean(),
  updatedAt: z.number()
})
export type ArtifactDataEntry = z.infer<typeof ArtifactDataEntry>

export const ArtifactData = z.object({
  entries: z.array(ArtifactDataEntry),
  canWrite: z.boolean(),
  // Differs when anything above does.
  version: z.string()
})
export type ArtifactData = z.infer<typeof ArtifactData>

/** Save an entry, or remove it when there is no `value`. */
export const ChangeArtifactDataRequest = z.object({
  key: ArtifactDataKey,
  personal: z.boolean().default(false),
  value: z.unknown().optional()
})
export type ChangeArtifactDataRequest = z.infer<typeof ChangeArtifactDataRequest>

export const SetArtifactDataAccessRequest = z.object({ open: z.boolean() })
export type SetArtifactDataAccessRequest = z.infer<typeof SetArtifactDataAccessRequest>

/** Why a change was not saved. */
export const ArtifactDataError = z.enum(['not_allowed', 'too_large', 'full', 'rate_limited'])
export type ArtifactDataError = z.infer<typeof ArtifactDataError>
