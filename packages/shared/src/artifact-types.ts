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

/**
 * What a person may do with an artifact, lowest first; each includes the ones
 * before it. 'owner' is never granted: it moves by transfer. Who has which is
 * decided in the Worker's artifacts/artifact-access.ts.
 */
export const ArtifactLevel = z.enum(['view', 'comment', 'edit', 'owner'])
export type ArtifactLevel = z.infer<typeof ArtifactLevel>

/** A level that a person or team can hold by grant. */
export const ArtifactGrantLevel = z.enum(['view', 'comment', 'edit'])
export type ArtifactGrantLevel = z.infer<typeof ArtifactGrantLevel>

export const ArtifactSummary = z.object({
  id: z.string(),
  slug: z.string(),
  title: z.string(),
  description: z.string(),
  visibility: ArtifactVisibility,
  tags: DocTags,
  createdAt: z.number(),
  updatedAt: z.number(),
  // The owner. Null once their account is deleted.
  createdBy: UserSummary.nullish(),
  // The CALLER's level.
  level: ArtifactLevel,
  // People and teams it is shared with by name. For its owner only.
  grantCount: z.number().nullish(),
  // It has a public link. For its owner only.
  isPublic: z.boolean().nullish(),
  // Open threads, and comments that are new to the caller. Null when they may not
  // read comments.
  comments: z.object({ open: z.number(), new: z.number() }).nullish(),
  // Same as level 'owner'. For app bundles loaded before `level` existed.
  canWrite: z.boolean()
})
export type ArtifactSummary = z.infer<typeof ArtifactSummary>

/**
 * An address on the artifact host where anyone can open ONE version of an artifact,
 * without signing in. New versions do not show there until the owner says so.
 */
export const ArtifactPublicLink = z.object({
  url: z.string(),
  // As visitors see it. Like the version, it does not follow the artifact.
  title: z.string(),
  revisionId: z.string(),
  // When the version it shows was published.
  revisionCreatedAt: z.number()
})
export type ArtifactPublicLink = z.infer<typeof ArtifactPublicLink>

/** Which version the public link shows. Makes the link if there is none. */
export const SetArtifactPublicLinkRequest = z.object({ revisionId: z.string().min(1) })
export type SetArtifactPublicLinkRequest = z.infer<typeof SetArtifactPublicLinkRequest>

export const ArtifactDetail = ArtifactSummary.extend({
  currentRevId: z.string(),
  // Who published the current version. Null once their account is deleted.
  publishedBy: UserSummary.nullish(),
  byteSize: z.number(),
  // Its shared data: whether everyone who can view may change it, and whether there
  // is any. For its owner only.
  data: z.object({ open: z.boolean(), any: z.boolean() }).nullish(),
  // For its owner only, and null where the deployment has no public links.
  publicAccess: z.object({ link: ArtifactPublicLink.nullable() }).nullish()
})
export type ArtifactDetail = z.infer<typeof ArtifactDetail>

// Of the artifact itself, visibility is all a person can change in the app; the
// rest is set by the agent that publishes the page.
export const UpdateArtifactRequest = z.object({ visibility: ArtifactVisibility })
export type UpdateArtifactRequest = z.infer<typeof UpdateArtifactRequest>

/** Who an artifact is shared with by name. For its owner only. */
export const ArtifactGrant = z.object({
  kind: z.enum(['user', 'team']),
  id: z.string(),
  name: z.string().nullish(),
  // People only.
  email: z.string().nullish(),
  level: ArtifactGrantLevel
})
export type ArtifactGrant = z.infer<typeof ArtifactGrant>

export const SetArtifactGrantRequest = z.object({ level: ArtifactGrantLevel })
export type SetArtifactGrantRequest = z.infer<typeof SetArtifactGrantRequest>

export const TransferArtifactRequest = z.object({ userId: z.string().min(1) })
export type TransferArtifactRequest = z.infer<typeof TransferArtifactRequest>

/** GET /api/admin/artifacts: any page, by what an admin needs to place or delete it. */
export const AdminArtifact = z.object({
  id: z.string(),
  title: z.string(),
  updatedAt: z.number(),
  // Null once their account is deleted.
  owner: UserSummary.nullable(),
  publicLink: ArtifactPublicLink.nullish()
})
export type AdminArtifact = z.infer<typeof AdminArtifact>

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
