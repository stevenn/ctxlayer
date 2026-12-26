import { Fragment, useCallback, useState } from 'react'
import { Alert, Badge, Button } from '@mantine/core'
import { useNavigate } from 'react-router-dom'
import { SortTh } from '../../../components/admin-bits'
import { ListPageShell } from '../../../components/list-page-shell'
import { ListSearch, ListToolbar, NoMatches } from '../../../components/list-toolbar'
import { clickableRow } from '../../../lib/a11y'
import { fetchAdminUpstreams, fetchAdminUpstreamTools } from '../../../lib/api'
import { useListSearch } from '../../../lib/use-list-search'
import { useLoad } from '../../../lib/use-load'
import { useOAuthFlashBanner } from '../../../lib/use-oauth-banner'
import { useTableSort } from '../../../lib/use-table-sort'
import { explain, signInLabel, type ToolsState } from './helpers'
import { CreateUpstreamModal } from './CreateUpstreamModal'
import { ExpandChevron } from '../../../components/expand-row'
import { ToolsExpansion } from './ToolsExpansion'

export function AdminUpstreams() {
  const { data: items, error } = useLoad(fetchAdminUpstreams, [], { explain })
  const [createOpen, setCreateOpen] = useState(false)
  const nav = useNavigate()
  const open = (id: string) => nav(`/app/admin/upstreams/${encodeURIComponent(id)}`)
  // Expanded upstream ids → lazy-fetched tool cache. Toggled by the
  // per-row chevron; the row's main click opens the upstream's page.
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set())
  const [toolsByUpstream, setToolsByUpstream] = useState<Map<string, ToolsState>>(new Map())
  // OAuth callbacks bounced via `return_to=admin` flash a slug or an error
  // code on the URL; surface it and clean the URL.
  const { banner: oauthBanner, clear: clearOauthBanner } = useOAuthFlashBanner()

  // Column sort. Defaults to display name ascending — the order the API
  // already returns, so the first paint is unchanged. Expanded rows are
  // tracked by id, so they follow their row through a re-sort.
  const search = useListSearch(items, (u) => [u.displayName, u.slug, u.url])
  const sort = useTableSort(
    search.filtered,
    {
      displayName: (u) => u.displayName.toLowerCase(),
      slug: (u) => u.slug,
      transport: (u) => u.transport,
      authStrategy: (u) => u.authStrategy,
      toolsCount: (u) => u.toolsCount,
      enabled: (u) => u.enabled
    },
    { key: 'displayName', descFirst: ['toolsCount', 'enabled'] }
  )
  const rows = sort.sorted

  // Toggle expand for a row. First time a row is expanded, lazy-fetch
  // its tool cache; subsequent toggles reuse the cached state.
  const toggleExpanded = useCallback((id: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) {
        next.delete(id)
        return next
      }
      next.add(id)
      // Fire-and-forget fetch on first expand. Skip if we already
      // have a ready/error state cached.
      setToolsByUpstream((cur) => {
        if (cur.has(id) && cur.get(id)!.kind !== 'loading') return cur
        const m = new Map(cur)
        m.set(id, { kind: 'loading' })
        return m
      })
      void fetchAdminUpstreamTools(id).then(
        (resp) =>
          setToolsByUpstream((cur) => {
            const m = new Map(cur)
            m.set(id, {
              kind: 'ready',
              tools: resp.tools,
              attachedSkills: resp.attachedSkills,
              attachedDocs: resp.attachedDocs
            })
            return m
          }),
        (err) =>
          setToolsByUpstream((cur) => {
            const m = new Map(cur)
            m.set(id, { kind: 'error', message: explain(err) })
            return m
          })
      )
      return next
    })
  }, [])

  return (
    <>
      <ListPageShell
        title="Admin · MCP servers"
        action={<Button onClick={() => setCreateOpen(true)}>+ New upstream</Button>}
        description={
          oauthBanner && (
            <Alert
              color={oauthBanner.kind === 'ok' ? 'green' : 'red'}
              variant="light"
              radius="sm"
              mb="md"
              withCloseButton
              onClose={clearOauthBanner}
            >
              {oauthBanner.message}
            </Alert>
          )
        }
        toolbar={
          items && items.length > 0 ? (
            <ListToolbar shown={rows?.length} total={items.length} noun="server">
              <ListSearch
                label="Search MCP servers"
                placeholder="Search by name, slug or URL…"
                value={search.query}
                onChange={search.setQuery}
              />
            </ListToolbar>
          ) : null
        }
        error={error}
        loading={!items && !error}
        empty={
          items && items.length === 0 ? (
            <>
              No upstreams yet. Click <strong>+ New upstream</strong> to register the first one
              (e.g. Notion HTTP MCP).
            </>
          ) : null
        }
      >
      {rows && rows.length === 0 && <NoMatches onClear={() => search.setQuery('')} />}
      {rows && rows.length > 0 && (
        <table className="data-table">
          <thead>
            <tr>
              <th className="cell-expand" aria-label="Details" />
              <SortTh sort={sort} column="displayName" label="Display name" />
              <SortTh sort={sort} column="slug" label="Slug" />
              <SortTh sort={sort} column="transport" label="Connection" />
              <SortTh sort={sort} column="authStrategy" label="Sign-in" />
              <SortTh sort={sort} column="toolsCount" label="Tools" />
              <SortTh sort={sort} column="enabled" label="Enabled" />
            </tr>
          </thead>
          <tbody>
            {rows.map((u) => {
              const expanded = expandedIds.has(u.id)
              const tools = toolsByUpstream.get(u.id)
              return (
                <Fragment key={u.id}>
                  <tr {...clickableRow(() => open(u.id))}>
                    <td className="cell-expand">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation()
                          toggleExpanded(u.id)
                        }}
                        aria-label={expanded ? 'Collapse tools' : 'Expand tools'}
                        style={{
                          background: 'none',
                          border: 'none',
                          padding: 0,
                          cursor: 'pointer',
                          userSelect: 'none',
                          display: 'inline-flex'
                        }}
                      >
                        <ExpandChevron open={expanded} />
                      </button>
                    </td>
                    <td style={{ fontWeight: 500 }}>
                      {u.displayName}
                      {u.private && (
                        <Badge color="violet" variant="light" ml={6}>
                          private
                        </Badge>
                      )}
                    </td>
                    <td className="text-muted">
                      <code>{u.slug}</code>
                    </td>
                    <td className="text-muted">{u.transport === 'sse' ? 'SSE' : 'Streamable HTTP'}</td>
                    <td className="text-muted">{signInLabel(u.authStrategy, u.authConfig)}</td>
                    <td className="text-muted">{u.toolsCount}</td>
                    <td>
                      <Badge color={u.enabled ? 'green' : 'gray'} variant="light">
                        {u.enabled ? 'enabled' : 'disabled'}
                      </Badge>
                    </td>
                  </tr>
                  {expanded && (
                    <tr style={{ background: 'var(--bg-surface)' }}>
                      <td />
                      <td colSpan={6} style={{ padding: '8px 12px' }}>
                        <ToolsExpansion
                          upstreamId={u.id}
                          slug={u.slug}
                          state={tools}
                          canAttach={!u.private}
                          onAttachmentsChanged={() => {
                            void fetchAdminUpstreamTools(u.id).then(
                              (resp) =>
                                setToolsByUpstream((cur) => {
                                  const m = new Map(cur)
                                  m.set(u.id, {
                                    kind: 'ready',
                                    tools: resp.tools,
                                    attachedSkills: resp.attachedSkills,
                                    attachedDocs: resp.attachedDocs
                                  })
                                  return m
                                }),
                              () => {
                                /* swallow — chips just won't update */
                              }
                            )
                          }}
                        />
                      </td>
                    </tr>
                  )}
                </Fragment>
              )
            })}
          </tbody>
        </table>
      )}
      </ListPageShell>

      {createOpen && (
        <CreateUpstreamModal
          onClose={() => setCreateOpen(false)}
          onCreated={(id) => {
            setCreateOpen(false)
            // Straight to Setup's neighbour: the page says what is left to do.
            open(id)
          }}
        />
      )}
    </>
  )
}
