import { useCallback, useEffect, useState } from 'react'
import type { AdminUpstreamRow } from '@ctxlayer/shared'
import { fetchAdminUpstreamTools } from '../../../lib/api'
import { Section, explain, type ToolsState } from './helpers'
import { ToolsCacheSection } from './ToolsCacheSection'
import { ToolsExpansion } from './ToolsExpansion'

/** The tools this upstream offers, and the skills and docs attached to them. */
export function ToolsTab({
  row,
  busy,
  onRefresh
}: {
  row: AdminUpstreamRow
  busy: boolean
  onRefresh: () => void
}) {
  const [state, setState] = useState<ToolsState>({ kind: 'loading' })
  const load = useCallback(() => {
    fetchAdminUpstreamTools(row.id).then(
      (r) =>
        setState({
          kind: 'ready',
          tools: r.tools,
          attachedSkills: r.attachedSkills,
          attachedDocs: r.attachedDocs
        }),
      (err) => setState({ kind: 'error', message: explain(err) })
    )
  }, [row.id])
  // Re-read whenever the list was refreshed (the row carries its timestamp).
  useEffect(load, [load, row.toolsCachedAt])

  return (
    <>
      <ToolsCacheSection row={row} busy={busy} onRefresh={onRefresh} />
      <Section title="Tools, with the skills and docs attached to them">
        <ToolsExpansion
          upstreamId={row.id}
          slug={row.slug}
          state={state}
          canAttach={!row.private}
          onAttachmentsChanged={load}
        />
      </Section>
    </>
  )
}
