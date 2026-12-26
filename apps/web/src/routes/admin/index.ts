// Barrel for the admin route group. apps/web/src/app.tsx imports
// these named exports — keep names stable when adding new pages.
export { AdminTeams } from './teams'
export { TeamPage } from './team-page'
export { AdminRoles } from './roles'
export { RolePage } from './role-page'
export { AdminProducts } from './products'
export { ProductPage } from './product-page'
export { AdminUpstreams } from './upstreams'
export { UpstreamPage } from './upstreams/UpstreamPage'
export { AdminGitSources } from './git-sources'
export { GitSourcePage } from './git-sources/GitSourcePage'
export { ConnectionPage } from './git-connections/ConnectionPage'
export { AdminUsers } from './users'
export { UserPage } from './user-page'
export { AdminInvites } from './invites'
export { AdminJoinCodes } from './join-codes'
export { AdminAudit } from './audit'
export { AdminOAuthClients } from './oauth-clients'
export { AdminUsage } from './usage'
export { AdminErrors } from './errors'
export { AdminJobs } from './jobs'
export { AdminArtifacts } from './artifacts'
export { AdminSkills } from './skills'
// NOTE: the skill body editor (SkillEditor) is intentionally NOT
// re-exported here. It pulls in the whole BlockNote/ProseMirror editor
// stack; App.tsx lazy-imports it straight from '../skills/skill-editor'
// (now shared by /app/skills and /app/admin/skills) so this barrel — and
// everything that statically imports it — stays out of the editor chunk.
