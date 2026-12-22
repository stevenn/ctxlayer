import { z } from 'zod'
import { UserSummary } from './docs-types'
import { DocTags } from './org-ia'

// Hosted artifacts: single-file HTML pages (docs/plan/P-artifacts.md).

/** Cap on one artifact's HTML file. */
export const ARTIFACT_MAX_BYTES = 10 * 1024 * 1024

/**
 * An artifact's permanent address, on the app host. PUBLIC CONTRACT: people put
 * these in documents and messages, so the shape never changes. It holds the id
 * alone: ids are random, never reused, and the same through every new version,
 * revert, new title and change of visibility.
 */
export const artifactPath = (id: string): string => `/a/${id}`

/** Accepts what people paste: a permanent address (or its path), an id or a slug. */
export const artifactIdFrom = (ref: string): string =>
  ref.trim().match(/^(?:https?:\/\/[^/]+)?\/a\/([^/?#]+)/)?.[1] ?? ref.trim()

/**
 * Sandbox tokens for an artifact page. Applied twice: in the response's CSP
 * header (the real control) and on the SPA's iframe.
 *
 * NEVER add `allow-same-origin`. Every artifact is served from one host, and
 * the opaque origin is what stops one artifact reading another's storage.
 */
export const ARTIFACT_SANDBOX =
  'allow-scripts allow-modals allow-downloads allow-popups allow-popups-to-escape-sandbox'

export const ArtifactVisibility = z.enum(['private', 'org'])
export type ArtifactVisibility = z.infer<typeof ArtifactVisibility>

export const ArtifactSummary = z.object({
  id: z.string(),
  slug: z.string(),
  title: z.string(),
  description: z.string(),
  visibility: ArtifactVisibility,
  tags: DocTags,
  createdAt: z.number(),
  updatedAt: z.number(),
  // Null once the author's account is deleted.
  createdBy: UserSummary.nullish(),
  // Whether the CALLER may share, revert and delete it (owner or admin).
  canWrite: z.boolean()
})
export type ArtifactSummary = z.infer<typeof ArtifactSummary>

export const ArtifactDetail = ArtifactSummary.extend({
  currentRevId: z.string(),
  byteSize: z.number()
})
export type ArtifactDetail = z.infer<typeof ArtifactDetail>

// Visibility is all a person can change in the app; the rest is set by the
// agent that publishes the page.
export const UpdateArtifactRequest = z.object({ visibility: ArtifactVisibility })
export type UpdateArtifactRequest = z.infer<typeof UpdateArtifactRequest>

export const ArtifactRevisionSummary = z.object({
  id: z.string(),
  author: UserSummary.nullish(),
  createdAt: z.number(),
  byteSize: z.number(),
  contentHash: z.string()
})
export type ArtifactRevisionSummary = z.infer<typeof ArtifactRevisionSummary>

// A short-lived signed URL on the artifact host. Load it at once; it is not a
// share link (that is `artifactPath`).
export const ArtifactViewUrl = z.object({
  url: z.string(),
  revisionId: z.string(),
  expiresAt: z.number()
})
export type ArtifactViewUrl = z.infer<typeof ArtifactViewUrl>
