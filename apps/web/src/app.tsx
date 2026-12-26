import { Suspense, lazy, type ReactNode } from 'react'
import { Navigate, Route } from 'react-router-dom'
import { NOTIFICATIONS_PATH, artifactPath } from '@ctxlayer/shared'
import { SignIn } from './routes/sign-in'
import { SearchHome } from './routes/search-home'
import { DocPathRedirect } from './routes/doc-path-redirect'
import { DocsWorkspace } from './routes/docs-list'
import { Upstreams } from './routes/upstreams'
import { Tools } from './routes/tools'
import { SkillsHome } from './routes/skills'
import { SkillPage } from './routes/skills/SkillPage'
import { ArtifactsHome } from './routes/artifacts'
import { ArtifactViewer } from './routes/artifacts/viewer'
import { NotificationsPage } from './routes/notifications'
import { McpSetup } from './routes/mcp-setup'
import { Usage } from './routes/usage'
import { Errors } from './routes/errors'
import {
  AdminUpstreams,
  UpstreamPage,
  AdminGitSources,
  GitSourcePage,
  ConnectionPage,
  AdminUsers,
  UserPage,
  AdminInvites,
  AdminJoinCodes,
  AdminTeams,
  TeamPage,
  AdminRoles,
  RolePage,
  AdminProducts,
  ProductPage,
  AdminUsage,
  AdminErrors,
  AdminJobs,
  AdminArtifacts,
  AdminAudit,
  AdminOAuthClients,
  AdminSkills
} from './routes/admin'
import { Shell } from './components/shell'
import { Loading } from './components/page-state'
import { RouteError } from './components/route-error'

// The editor stack (BlockNote + ProseMirror + Yjs) is by far the heaviest
// dependency subtree in the app. Only two routes pull it in — lazy-load
// them so sign-in / search / admin don't ship megabytes of editor code.
// Chunk-load failures throw during render and land in the RouteError
// boundary like any other render error.
const DocsEditor = lazy(() =>
  import('./routes/docs-editor').then((m) => ({ default: m.DocsEditor }))
)
const SkillEditor = lazy(() =>
  import('./routes/skills/skill-editor').then((m) => ({ default: m.SkillEditor }))
)

function Lazily({ children }: { children: ReactNode }) {
  return <Suspense fallback={<Loading />}>{children}</Suspense>
}

/**
 * Returns the route tree as a fragment of `<Route>` elements. Consumed
 * by `createRoutesFromElements` in `main.tsx`, which feeds a data
 * router (createBrowserRouter). Data router is required so the editor
 * can use `useBlocker` for the unsaved-changes confirm dialog.
 *
 * Error boundaries live at two levels: the root one catches anything
 * (incl. failures in Shell itself); the pathless route under /app keeps
 * page-level render errors INSIDE the Shell's Outlet so navigation
 * survives. Both handle the ApiError(401) → /sign-in redirect.
 */
export function appRoutes() {
  return (
    <Route errorElement={<RouteError />}>
      <Route path="/sign-in" element={<SignIn />} />
      {/* Outside the Shell: an artifact gets the whole window. */}
      <Route path={artifactPath(':id')} element={<ArtifactViewer />} />
      <Route path="/app" element={<Shell />}>
        <Route errorElement={<RouteError inShell />}>
          <Route index element={<Navigate to="/app/search" replace />} />
          <Route path="search" element={<SearchHome />} />
          {/* Browse workspace: tree of docs + read-only preview. The :id
              variant previews that doc in place (deep-linkable). Editing is
              the explicit, separate /edit route below. */}
          <Route path="docs" element={<DocsWorkspace />} />
          <Route path="docs/:id" element={<DocsWorkspace />} />
          <Route
            path="docs/:id/edit"
            element={
              <Lazily>
                <DocsEditor />
              </Lazily>
            }
          />
          <Route path="upstreams" element={<Upstreams />} />
          <Route path="tools" element={<Tools />} />
          {/* Lists open an object on a page of its own (`…/:id`); there are no
              slide-out drawers. A skill's body is edited at `…/:id/edit`. */}
          <Route path="skills" element={<SkillsHome />} />
          <Route path="skills/:id" element={<SkillPage />} />
          <Route
            path="skills/:id/edit"
            element={
              <Lazily>
                <SkillEditor basePath="/app/skills" homeLabel="Skills" />
              </Lazily>
            }
          />
          <Route path="artifacts" element={<ArtifactsHome />} />
          <Route path="notifications" element={<NotificationsPage />} />
          {/* Its address before it was renamed: emails that were sent link to it. */}
          <Route path="inbox" element={<Navigate to={NOTIFICATIONS_PATH} replace />} />
          <Route path="mcp-setup" element={<McpSetup />} />
          <Route path="usage" element={<Usage />} />
          <Route path="errors" element={<Errors />} />
          <Route path="admin/upstreams" element={<AdminUpstreams />} />
          <Route path="admin/upstreams/:id" element={<UpstreamPage />} />
          <Route path="admin/git-sources" element={<AdminGitSources />} />
          <Route path="admin/git-sources/:id" element={<GitSourcePage />} />
          <Route path="admin/git-connections/:id" element={<ConnectionPage />} />
          <Route path="admin/users" element={<AdminUsers />} />
          <Route path="admin/users/:id" element={<UserPage />} />
          <Route path="admin/invites" element={<AdminInvites />} />
          <Route path="admin/join-codes" element={<AdminJoinCodes />} />
          <Route path="admin/teams" element={<AdminTeams />} />
          <Route path="admin/teams/:id" element={<TeamPage />} />
          <Route path="admin/roles" element={<AdminRoles />} />
          <Route path="admin/roles/:id" element={<RolePage />} />
          <Route path="admin/products" element={<AdminProducts />} />
          <Route path="admin/products/:id" element={<ProductPage />} />
          <Route path="admin/usage" element={<AdminUsage />} />
          <Route path="admin/errors" element={<AdminErrors />} />
          <Route path="admin/jobs" element={<AdminJobs />} />
          <Route path="admin/artifacts" element={<AdminArtifacts />} />
          <Route path="admin/audit" element={<AdminAudit />} />
          <Route path="admin/oauth-clients" element={<AdminOAuthClients />} />
          <Route path="admin/skills" element={<AdminSkills />} />
          <Route
            path="admin/skills/:id"
            element={<SkillPage basePath="/app/admin/skills" homeLabel="Admin · Skills" admin />}
          />
          <Route
            path="admin/skills/:id/edit"
            element={
              <Lazily>
                <SkillEditor basePath="/app/admin/skills" homeLabel="Admin · Skills" />
              </Lazily>
            }
          />
        </Route>
      </Route>
      {/* OKF concept-path URLs (/dir/slug.md) resolve to the doc; anything
          else falls back to search. */}
      <Route path="*" element={<DocPathRedirect />} />
    </Route>
  )
}
