import type { Env } from '../../env'
import { activeUsersTool } from './admin'
import { commentOnArtifact, listArtifactCommentsTool } from './artifact-comments'
import { readArtifactData, writeArtifactData } from './artifact-data'
import { getArtifact, listArtifacts, publishArtifact, shareArtifact } from './artifacts'
import { getDoc, searchDocsTool } from './docs'
import { listMyContext, whoami } from './identity'
import { draftSkill, saveDraftSkillTool } from './skill-drafting'
import { getSkill, listSkills } from './skills'
import { listTasks, pollTask } from './tasks'
import type { BuiltinTool } from './types'
import { describeUpstream, listUpstreams } from './upstreams'

/**
 * Every built-in both lanes serve, in the order the agent sees them in
 * `tools/list`. `reload_upstreams` is deliberately absent: what "reload"
 * means depends on the lane (the session lane refreshes its live registry;
 * the stateless lane has nothing cached to refresh), so each lane defines its
 * own and inserts it at `RELOAD_UPSTREAMS_POSITION`.
 */
export const SHARED_BUILTINS: readonly BuiltinTool[] = [
  whoami,
  listMyContext,
  listUpstreams,
  describeUpstream,
  getDoc,
  searchDocsTool,
  activeUsersTool,
  pollTask,
  listTasks,
  listSkills,
  getSkill,
  draftSkill,
  saveDraftSkillTool,
  publishArtifact,
  shareArtifact,
  listArtifacts,
  getArtifact,
  listArtifactCommentsTool,
  commentOnArtifact,
  readArtifactData,
  writeArtifactData
]

/** Built-ins this deployment does not offer (no artifact host, for example). */
export function disabledBuiltinNames(env: Env): Set<string> {
  return new Set(SHARED_BUILTINS.filter((t) => t.enabled?.(env) === false).map((t) => t.name))
}

/** Index in `SHARED_BUILTINS` before which a lane registers `reload_upstreams`. */
export const RELOAD_UPSTREAMS_POSITION = 4

export type { BuiltinCall, BuiltinResult, BuiltinTool } from './types'
