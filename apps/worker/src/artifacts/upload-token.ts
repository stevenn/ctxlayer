/**
 * Token in an upload URL: lets one user store one version of one artifact.
 * `revisionId` is the primary key of the version it creates, which is what
 * makes the token single-use (see upload-route.ts).
 */

import { tokenKind } from './signed-token'

export const UPLOAD_TOKEN_TTL_SECONDS = 10 * 60

const kind = tokenKind(
  'artifact-upload:v1.',
  ['userId', 'artifactId', 'revisionId'] as const,
  UPLOAD_TOKEN_TTL_SECONDS
)
export const signUploadToken = kind.sign
export const verifyUploadToken = kind.verify
