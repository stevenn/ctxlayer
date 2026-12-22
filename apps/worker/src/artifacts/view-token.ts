/** Token in a page's URL on the artifact host: one stored version, for a minute. */

import { tokenKind } from './signed-token'

export const VIEW_TOKEN_TTL_SECONDS = 60

const kind = tokenKind(
  'artifact-view:v1.',
  ['artifactId', 'revisionId'] as const,
  VIEW_TOKEN_TTL_SECONDS
)
export const signViewToken = kind.sign
export const verifyViewToken = kind.verify
