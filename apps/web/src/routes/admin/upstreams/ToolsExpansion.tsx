import { useState } from 'react'
import {
  Alert,
  Badge,
  Button,
  CopyButton,
  Group,
  Spoiler,
  Stack,
  Text,
  Tooltip,
  UnstyledButton
} from '@mantine/core'
import { mangleToolName } from '@ctxlayer/shared'
import { ListSearch, ListToolbar, NoMatches } from '../../../components/list-toolbar'
import { useListSearch } from '../../../lib/use-list-search'
import { relativeTime } from '../../../lib/time'
import type { ToolsState } from './helpers'
import { UpstreamSkillAttachModal } from './AttachModal'

/** Descriptions run to whole pages: show four 18px lines, the rest on request. */
const DESCRIPTION_FOLD = 72

/** From this many tools on, the table gets a search. */
const SEARCH_FROM = 8

/**
 * Body of the expanded tools row. Three states:
 *  - loading: first fetch in flight
 *  - error:   fetch failed — show inline alert
 *  - ready:   render a compact nested table of cached tools
 *
 * The agent-visible name is computed client-side via `mangleToolName`
 * — same rule the worker uses to register the tool with the MCP
 * server, so the value here matches exactly what the model sees.
 */
export function ToolsExpansion({
  upstreamId,
  slug,
  state,
  canAttach,
  onAttachmentsChanged
}: {
  upstreamId: string
  slug: string
  state: ToolsState | undefined
  // False for a private upstream: attachments are org-readable, so the
  // worker refuses them until it is shared.
  canAttach: boolean
  onAttachmentsChanged: () => void
}) {
  const [attachOpen, setAttachOpen] = useState<{ toolName: string } | null>(null)

  const search = useListSearch(state?.kind === 'ready' ? state.tools : null, (t) => [
    t.toolName,
    mangleToolName(slug, t.toolName),
    t.description
  ])

  if (!state || state.kind === 'loading') {
    return (
      <Text c="dimmed" fz="xs">
        Loading tools…
      </Text>
    )
  }
  if (state.kind === 'error') {
    return (
      <Alert color="red" variant="light" radius="sm">
        {state.message}
      </Alert>
    )
  }
  const shown = search.filtered ?? state.tools
  return (
    <>
      {/* Whole-upstream attachments (tool_name='') */}
      <Group justify="space-between" align="flex-start" mb="xs">
        <div style={{ minWidth: 0 }}>
          <Text fz="xs" fw={600} c="dimmed" mb={4}>
            Attached to this upstream (whole upstream)
          </Text>
          {state.attachedSkills.length === 0 && state.attachedDocs.length === 0 ? (
            <Text fz="xs" c="dimmed">
              No skills or docs attached to the upstream root.
            </Text>
          ) : (
            <Group gap={6}>
              {state.attachedSkills.map((s) => (
                <Badge
                  key={`s-${s.slug}`}
                  color="violet"
                  variant="light"
                  size="sm"
                  title={`Skill: ${s.title}`}
                >
                  🧠 {s.title}
                </Badge>
              ))}
              {state.attachedDocs.map((d) => (
                <Badge
                  key={`d-${d.slug}`}
                  color="blue"
                  variant="light"
                  size="sm"
                  title={`Doc: ${d.title}`}
                >
                  📄 {d.title}
                </Badge>
              ))}
            </Group>
          )}
        </div>
        {canAttach && (
          <Button size="xs" variant="default" onClick={() => setAttachOpen({ toolName: '' })}>
            Attach skill
          </Button>
        )}
      </Group>

      {state.tools.length >= SEARCH_FROM && (
        <ListToolbar shown={shown.length} total={state.tools.length} noun="tool">
          <ListSearch
            label="Search tools"
            placeholder="Search by name or description…"
            value={search.query}
            onChange={search.setQuery}
          />
        </ListToolbar>
      )}

      {state.tools.length === 0 ? (
        <Text c="dimmed" fz="xs">
          No tools cached yet. Open the upstream and click <strong>Refresh tools</strong> on its Tools tab to
          populate.
        </Text>
      ) : shown.length === 0 ? (
        <NoMatches onClear={() => search.setQuery('')} />
      ) : (
        <table className="data-table" style={{ marginTop: 0 }}>
          <thead>
            <tr>
              <th style={{ width: '23%', minWidth: 180 }}>Tool</th>
              <th style={{ minWidth: 280 }}>Description</th>
              <th style={{ width: '15%' }}>Attached / schema</th>
              {canAttach && <th style={{ width: 90 }} aria-label="Actions" />}
            </tr>
          </thead>
          <tbody>
            {shown.map((t) => (
              <tr key={t.toolName}>
                <td style={{ overflowWrap: 'anywhere' }}>
                  <code style={{ fontSize: 12, fontWeight: 500 }}>{t.toolName}</code>
                  <AgentName name={mangleToolName(slug, t.toolName)} />
                </td>
                <td className="text-muted">
                  {t.description ? (
                    <Spoiler
                      maxHeight={DESCRIPTION_FOLD}
                      showLabel="Show more"
                      hideLabel="Show less"
                      styles={{ control: { fontSize: 12 } }}
                    >
                      <div style={{ fontSize: 12, lineHeight: '18px', whiteSpace: 'pre-line', overflowWrap: 'anywhere' }}>
                        {t.description.trim()}
                      </div>
                    </Spoiler>
                  ) : (
                    <span style={{ opacity: 0.5 }}>—</span>
                  )}
                </td>
                <td>
                  <Stack gap={2}>
                    <Group gap={4}>
                      {t.attachedSkills.map((s) => (
                        <Badge
                          key={`ts-${s.slug}`}
                          color="violet"
                          variant="light"
                          size="xs"
                          title={`Skill: ${s.title}`}
                        >
                          🧠 {s.title}
                        </Badge>
                      ))}
                      {t.attachedDocs.map((d) => (
                        <Badge
                          key={`td-${d.slug}`}
                          color="blue"
                          variant="light"
                          size="xs"
                          title={`Doc: ${d.title}`}
                        >
                          📄 {d.title}
                        </Badge>
                      ))}
                    </Group>
                    {t.lastSchemaChangeAt ? (
                      <Tooltip
                        label={
                          t.lastDiffSummary ??
                          'Schema hash changed but no per-property diff was recorded for this refresh.'
                        }
                        multiline
                        maw={360}
                        withArrow
                        position="top-start"
                      >
                        <Text fz={10} c="yellow" style={{ cursor: 'help' }}>
                          ⚠ schema changed {relativeTime(t.lastSchemaChangeAt, '')}
                        </Text>
                      </Tooltip>
                    ) : null}
                  </Stack>
                </td>
                {canAttach && (
                  <td>
                    <Button
                      size="compact-xs"
                      variant="subtle"
                      onClick={() => setAttachOpen({ toolName: t.toolName })}
                    >
                      Attach
                    </Button>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {attachOpen && (
        <UpstreamSkillAttachModal
          upstreamId={upstreamId}
          upstreamSlug={slug}
          toolName={attachOpen.toolName}
          onClose={() => setAttachOpen(null)}
          onAttached={() => {
            setAttachOpen(null)
            onAttachmentsChanged()
          }}
        />
      )}
    </>
  )
}

/** The name the model sees, under the tool's own name; click to copy. */
function AgentName({ name }: { name: string }) {
  return (
    <CopyButton value={name}>
      {({ copied, copy }) => (
        <Tooltip label={copied ? 'Copied!' : 'Name agents see — click to copy'} withArrow>
          <UnstyledButton
            onClick={copy}
            aria-label={`Copy agent-visible name ${name}`}
            style={{ display: 'block', marginTop: 2 }}
          >
            <code style={{ fontSize: 11, color: 'var(--text-dim)' }}>{name}</code>
          </UnstyledButton>
        </Tooltip>
      )}
    </CopyButton>
  )
}
