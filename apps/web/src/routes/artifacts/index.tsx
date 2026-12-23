import { useMemo, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { Alert, Badge, Checkbox, Group, Select, Stack, Text, TextInput } from '@mantine/core'
import { artifactPath, type ArtifactSummary } from '@ctxlayer/shared'
import { ListPageShell } from '../../components/list-page-shell'
import { clickableRow } from '../../lib/a11y'
import {
  fetchArtifactMentions,
  fetchArtifacts,
  fetchMe,
  fetchProducts,
  fetchTeams
} from '../../lib/api'
import { personLabel } from '../../lib/person'
import { relativeTime } from '../../lib/time'
import { useLoad } from '../../lib/use-load'
import { explain, THREAD_PARAM } from './helpers'
import { isPrivate, VisibilityBadge } from './VisibilityBadge'

/**
 * Artifacts (/app/artifacts): the HTML pages the caller may open, meaning
 * their own plus everything shared with them (an admin sees all).
 */
export function ArtifactsHome() {
  const nav = useNavigate()
  const [query, setQuery] = useState('')
  const [tag, setTag] = useState<string | null>(null)
  const [mine, setMine] = useState(false)
  const [myPrivate, setMyPrivate] = useState(false)

  const { data: items, error } = useLoad((s) => fetchArtifacts(s), [], { explain })
  const quiet = { onError: () => {} }
  const { data: mentions } = useLoad((s) => fetchArtifactMentions(s), [], quiet)
  const { data: me } = useLoad((s) => fetchMe(s), [], quiet)
  const { data: teams } = useLoad((s) => fetchTeams(s), [], quiet)
  const { data: products } = useLoad((s) => fetchProducts(s), [], quiet)

  const tagOptions = useMemo(() => {
    const names = new Map([...(teams ?? []), ...(products ?? [])].map((o) => [o.id, o.displayName]))
    const used = new Set((items ?? []).flatMap(tagValues))
    return [...used]
      .map((value) => ({ value, label: names.get(value) ?? value }))
      .sort((a, b) => a.label.localeCompare(b.label))
  }, [items, teams, products])

  const q = query.trim().toLowerCase()
  const isMine = (a: ArtifactSummary) => !!me && a.createdBy?.id === me.id
  const filtered = (items ?? []).filter(
    (a) =>
      (!mine || isMine(a)) &&
      // By author too: an admin also sees other people's private pages.
      (!myPrivate || (isMine(a) && isPrivate(a))) &&
      (!tag || tagValues(a).includes(tag)) &&
      (!q ||
        [a.title, a.description, personLabel(a.createdBy), ...a.tags.tags].some((text) =>
          text.toLowerCase().includes(q)
        ))
  )

  return (
    <ListPageShell
      title="Artifacts"
      action={
        <Group gap="xs">
          <Checkbox
            size="xs"
            label="Mine"
            checked={mine}
            onChange={(e) => setMine(e.currentTarget.checked)}
          />
          <Checkbox
            size="xs"
            label="My private"
            checked={myPrivate}
            onChange={(e) => setMyPrivate(e.currentTarget.checked)}
          />
          <Select
            size="xs"
            aria-label="Filter by tag"
            placeholder="All tags"
            data={tagOptions}
            value={tag}
            onChange={setTag}
            clearable
            searchable
            w={160}
          />
          <TextInput
            size="xs"
            aria-label="Filter artifacts"
            placeholder="Filter by title, owner or tag…"
            value={query}
            onChange={(e) => setQuery(e.currentTarget.value)}
            w={240}
          />
        </Group>
      }
      description={
        <Text fz="sm" c="dimmed" mb="md">
          HTML pages published with Claude. A page is private until its owner shares it.
        </Text>
      }
      error={error}
      loading={!items && !error}
      empty={
        items?.length === 0 ? (
          <Text c="dimmed">No artifacts yet. Pages you publish with Claude appear here.</Text>
        ) : null
      }
    >
      {!!mentions?.length && (
        <Alert title="You are mentioned" variant="light" radius="md" mb="md">
          <Stack gap={4} role="list">
            {mentions.map((m) => (
              <Text fz="sm" role="listitem" key={`${m.artifactId}:${m.threadId}:${m.createdAt}`}>
                {m.author ? personLabel(m.author) : 'A former member'} in a comment on{' '}
                <Link to={`${artifactPath(m.artifactId)}?${THREAD_PARAM}=${m.threadId}`}>
                  {m.title}
                </Link>
                , {relativeTime(m.createdAt)}
              </Text>
            ))}
          </Stack>
        </Alert>
      )}
      {items && filtered.length === 0 && <Text c="dimmed">No artifacts match these filters.</Text>}
      {filtered.length > 0 && (
        <table className="data-table">
          <thead>
            <tr>
              <th>Title</th>
              <th>Tags</th>
              <th>Visibility</th>
              <th>Owner</th>
              <th>Updated</th>
            </tr>
          </thead>
          <tbody>
            {filtered.map((a) => (
              <tr key={a.id} {...clickableRow(() => nav(artifactPath(a.id)))}>
                <td>
                  <Group gap={6}>
                    <span style={{ fontWeight: 500 }}>{a.title}</span>
                    {!!a.comments?.new && (
                      <Badge size="xs" variant="light">
                        {a.comments.new} new comment{a.comments.new === 1 ? '' : 's'}
                      </Badge>
                    )}
                  </Group>
                  <Text fz="xs" c="dimmed" lineClamp={1}>
                    {a.description}
                  </Text>
                </td>
                <td className="text-muted">{a.tags.tags.join(', ')}</td>
                <td>
                  <VisibilityBadge artifact={a} />
                </td>
                <td className="text-muted" title={a.createdBy?.email || undefined}>
                  {personLabel(a.createdBy)}
                </td>
                <td className="text-muted">{relativeTime(a.updatedAt)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </ListPageShell>
  )
}

function tagValues(a: ArtifactSummary): string[] {
  return [...a.tags.tags, ...a.tags.teams, ...a.tags.products]
}
