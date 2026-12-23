/**
 * Token in the URL that downloads the stored file, unchanged. Not a view token: a
 * viewed page has ctxlayer's own script in it, which must not be published again.
 */

import { tokenKind } from './signed-token'

export const SOURCE_TOKEN_TTL_SECONDS = 60

const kind = tokenKind(
  'artifact-source:v1.',
  ['artifactId', 'revisionId'] as const,
  SOURCE_TOKEN_TTL_SECONDS
)
export const signSourceToken = kind.sign
export const verifySourceToken = kind.verify
