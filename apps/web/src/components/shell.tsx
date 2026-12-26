import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom'
import { useEffect, useState } from 'react'
import { Button, Stack, Text, UnstyledButton } from '@mantine/core'
import { ApiError, ApiSchemaError, fetchConfig, fetchMe, signOut } from '../lib/api'
import type { MeResponse } from '@ctxlayer/shared'
import { BrandMorph } from './brand-morph'
import { StandInMascot } from './mascot'
import { Loading, PageState } from './page-state'
import { NotificationBell } from './notification-bell'
import { UserMenu } from './user-menu'
import { resetInbox } from '../lib/inbox'
import { useLoad } from '../lib/use-load'

type Status =
  | { kind: 'loading' }
  | { kind: 'ready'; me: MeResponse }
  | { kind: 'error'; message: string }

interface NavSpec {
  to: string
  label: string
  // True only when the current path is THIS link (so nested routes
  // like /app/docs/:id still light the Docs nav).
  matches?: (pathname: string) => boolean
}

const ARTIFACTS_PATH = '/app/artifacts'
const ADMIN_ARTIFACTS_PATH = '/app/admin/artifacts'

const PRIMARY_NAV: NavSpec[] = [
  {
    to: '/app/search',
    label: 'Search',
    matches: (p) => p === '/app' || p.startsWith('/app/search')
  },
  { to: '/app/docs', label: 'Context', matches: (p) => p.startsWith('/app/docs') },
  { to: '/app/skills', label: 'Skills', matches: (p) => p.startsWith('/app/skills') },
  {
    to: ARTIFACTS_PATH,
    label: 'Artifacts',
    matches: (p) => p.startsWith(ARTIFACTS_PATH)
  }
]

const CONNECT_NAV: NavSpec[] = [
  { to: '/app/tools', label: 'Tools' },
  { to: '/app/upstreams', label: 'My connections' },
  { to: '/app/mcp-setup', label: 'MCP setup' }
]

const ACTIVITY_NAV: NavSpec[] = [
  { to: '/app/usage', label: 'Usage' },
  { to: '/app/errors', label: 'Errors' }
]

const ADMIN_NAV: NavSpec[] = [
  {
    to: '/app/admin/upstreams',
    label: 'MCP servers',
    matches: (p) => p.startsWith('/app/admin/upstreams')
  },
  {
    to: '/app/admin/git-sources',
    label: 'Git repos',
    matches: (p) =>
      p.startsWith('/app/admin/git-sources') || p.startsWith('/app/admin/git-connections')
  },
  { to: '/app/admin/skills', label: 'Skills', matches: (p) => p.startsWith('/app/admin/skills') },
  { to: ADMIN_ARTIFACTS_PATH, label: 'Artifacts' },
  { to: '/app/admin/users', label: 'Users', matches: (p) => p.startsWith('/app/admin/users') },
  { to: '/app/admin/invites', label: 'Invites' },
  { to: '/app/admin/join-codes', label: 'Join codes' },
  { to: '/app/admin/teams', label: 'Teams', matches: (p) => p.startsWith('/app/admin/teams') },
  { to: '/app/admin/roles', label: 'Roles', matches: (p) => p.startsWith('/app/admin/roles') },
  { to: '/app/admin/products', label: 'Products', matches: (p) => p.startsWith('/app/admin/products') },
  { to: '/app/admin/usage', label: 'Usage' },
  { to: '/app/admin/errors', label: 'Errors' },
  { to: '/app/admin/jobs', label: 'Jobs' },
  { to: '/app/admin/audit', label: 'Audit' },
  { to: '/app/admin/oauth-clients', label: 'Connected AI clients' }
]

const ADMIN_PREFIX = '/app/admin'

export function Shell() {
  const nav = useNavigate()
  const location = useLocation()
  const [status, setStatus] = useState<Status>({ kind: 'loading' })
  // Only for a narrow window, where the menu covers the page.
  const [menuOpen, setMenuOpen] = useState(false)
  const [brandHover, setBrandHover] = useState(false)
  const inAdmin = location.pathname.startsWith(ADMIN_PREFIX)
  const [adminOpen, setAdminOpen] = useState(inAdmin)
  useEffect(() => {
    setMenuOpen(false)
    if (location.pathname.startsWith(ADMIN_PREFIX)) setAdminOpen(true)
  }, [location.pathname])
  // Best-effort: if the config read fails the menu entry just stays hidden.
  const { data: config } = useLoad((signal) => fetchConfig(signal), [], { onError: () => {} })

  useEffect(() => {
    const ctrl = new AbortController()
    fetchMe(ctrl.signal).then(
      (me) => {
        if (!ctrl.signal.aborted) setStatus({ kind: 'ready', me })
      },
      (err) => {
        if (ctrl.signal.aborted) return
        if (err instanceof ApiError && err.status === 401) {
          nav('/sign-in', { replace: true })
          return
        }
        const message =
          err instanceof ApiSchemaError
            ? 'The server returned an unexpected response shape.'
            : err instanceof ApiError
              ? `Sign-in check failed (HTTP ${err.status}).`
              : 'Could not reach the server.'
        setStatus({ kind: 'error', message })
      }
    )
    return () => ctrl.abort()
  }, [nav])

  if (status.kind === 'loading') {
    return (
      <div className="auth-shell">
        <Loading />
      </div>
    )
  }
  if (status.kind === 'error') {
    return (
      <div className="auth-shell">
        <PageState mood="error" title="Something went wrong">
          <Stack gap="md" align="center">
            <Text c="dimmed">{status.message}</Text>
            <Button onClick={() => window.location.reload()}>Retry</Button>
          </Stack>
        </PageState>
      </div>
    )
  }

  const { me } = status
  // Artifacts are only there on deployments with an artifact host.
  const links = (items: NavSpec[]) =>
    items
      .filter(
        (i) => config?.artifacts || (i.to !== ARTIFACTS_PATH && i.to !== ADMIN_ARTIFACTS_PATH)
      )
      .map((item) => <NavItem key={item.to} item={item} pathname={location.pathname} />)

  async function onSignOut() {
    resetInbox()
    try {
      await signOut()
    } catch (err) {
      // Even if the server call fails (e.g. CSRF cookie missing), the
      // user clearly wants out — bounce them to /sign-in.
      console.warn('signout call failed', err)
    } finally {
      nav('/sign-in', { replace: true })
    }
  }

  return (
    <div className="shell">
      <aside className={`sidebar${menuOpen ? ' is-open' : ''}`}>
        <div className="sidebar-head">
          <Link
            to="/app/search"
            className="sidebar-brand"
            onPointerEnter={() => setBrandHover(true)}
            onPointerLeave={() => setBrandHover(false)}
          >
            <BrandMorph size={20} active={brandHover} />
            <span>ctxlayer</span>
          </Link>
          <div style={{ display: 'flex' }}>
            {config?.artifacts && <NotificationBell />}
            <UnstyledButton
              className="notification-bell sidebar-toggle"
              aria-label="Menu"
              aria-expanded={menuOpen}
              onClick={() => setMenuOpen((open) => !open)}
            >
              <LineIcon d={menuOpen ? 'm5 5 10 10M15 5 5 15' : 'M3 6h14M3 10h14M3 14h14'} />
            </UnstyledButton>
          </div>
        </div>

        <div className="sidebar-body">
          <nav className="sidebar-nav" aria-label="Main">
            {links(PRIMARY_NAV)}
            <div className="sidebar-group-label">Connect</div>
            {links(CONNECT_NAV)}
            <div className="sidebar-group-label">Activity</div>
            {links(ACTIVITY_NAV)}
            {me.role === 'admin' && (
              <>
                <button
                  type="button"
                  className="sidebar-group-label"
                  aria-expanded={adminOpen}
                  onClick={() => setAdminOpen((open) => !open)}
                >
                  Admin
                  <LineIcon className="sidebar-chevron" size={14} d="m7.5 5 5 5-5 5" />
                </button>
                {adminOpen && links(ADMIN_NAV)}
              </>
            )}
          </nav>
          <div className="sidebar-footer">
            <div className="mascot-perch">
              <StandInMascot />
              <UserMenu me={me} onSignOut={onSignOut} />
            </div>
          </div>
        </div>
      </aside>

      <main className="main-content">
        <Outlet />
      </main>
    </div>
  )
}

function LineIcon({ d, size = 18, className }: { d: string; size?: number; className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 20 20"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={d} />
    </svg>
  )
}

function NavItem({ item, pathname }: { item: NavSpec; pathname: string }) {
  const active = item.matches ? item.matches(pathname) : pathname === item.to
  return (
    <NavLink to={item.to} className={`nav-item${active ? ' active' : ''}`}>
      {item.label}
    </NavLink>
  )
}
