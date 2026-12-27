/**
 * Public links: one version of an artifact, for anyone, without signing in
 * (docs/plan/P-artifacts.md, "Public links"). Off unless the deployment turns them on;
 * turning them off stops every link at once.
 *
 * Only a person makes one, in the app. Do NOT add a tool for it: an agent that acts
 * on injected instructions could then put the organization's text on the internet.
 * For the same reason a link stays on its version when a new one is published.
 */

import type { ArtifactPublicLink } from '@ctxlayer/shared'
import type { PublicLinkRow } from '../db/queries/artifact-public-links'
import type { Env } from '../env'
import { artifactHostUrl } from '../util/artifact-host'

export const publicLinksOn = (env: Env): boolean =>
  env.ARTIFACT_PUBLIC_LINKS === 'on' && artifactHostUrl(env) !== null

export const publicPagePath = (linkId: string) => `/_artifact/public/${linkId}`

export const toPublicLink = (env: Env, row: PublicLinkRow): ArtifactPublicLink => ({
  url: `${artifactHostUrl(env)}${publicPagePath(row.id)}`,
  title: row.title,
  revisionId: row.revision_id,
  revisionCreatedAt: row.revision_created_at
})
