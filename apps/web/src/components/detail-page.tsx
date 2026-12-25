import type { ReactNode } from 'react'
import { Alert, Button, Group, Stack, Tabs, Text, Title } from '@mantine/core'
import { Link, useSearchParams } from 'react-router-dom'

export interface DetailTab {
  value: string
  label: string
  content: ReactNode
}

/**
 * The selected tab lives in `?tab=`, so a tab has an address: a reload, a
 * shared link and the return from an OAuth round-trip all land on it.
 */
export function useTabParam(tabs: readonly string[]): [string, (tab: string) => void] {
  const [params, setParams] = useSearchParams()
  const asked = params.get('tab')
  const current = asked && tabs.includes(asked) ? asked : (tabs[0] ?? '')
  const set = (tab: string) => {
    const next = new URLSearchParams(params)
    if (tab === tabs[0]) next.delete('tab')
    else next.set('tab', tab)
    setParams(next, { replace: true })
  }
  return [current, set]
}

/**
 * One admin object on a page of its own: a way back, what it is, and its
 * tasks split over tabs. Replaces the slide-out drawer, which had no
 * address, lost edits when closed and put every task in one long scroll.
 * Panels stay mounted, so an unsaved edit survives a look at another tab.
 */
export function DetailPage({
  backTo,
  backLabel,
  title,
  badges,
  subtitle,
  alerts,
  tabs
}: {
  backTo: string
  backLabel: string
  title: string
  badges?: ReactNode
  subtitle?: ReactNode
  /** Banners above the tabs (errors, notices). */
  alerts?: ReactNode
  tabs: DetailTab[]
}) {
  const [tab, setTab] = useTabParam(tabs.map((t) => t.value))
  return (
    <>
      <Text fz="sm" mb={6}>
        <Link to={backTo}>← {backLabel}</Link>
      </Text>
      <Group gap="sm" align="center" mb={subtitle ? 2 : 'md'}>
        <Title order={2}>{title}</Title>
        {badges}
      </Group>
      {subtitle && (
        <Text fz="sm" c="dimmed" mb="md" style={{ overflowWrap: 'anywhere' }}>
          {subtitle}
        </Text>
      )}
      {alerts}
      <Tabs value={tab} onChange={(v) => v && setTab(v)}>
        <Tabs.List mb="md">
          {tabs.map((t) => (
            <Tabs.Tab key={t.value} value={t.value}>
              {t.label}
            </Tabs.Tab>
          ))}
        </Tabs.List>
        {tabs.map((t) => (
          <Tabs.Panel key={t.value} value={t.value}>
            <Stack gap="lg" maw={760}>
              {t.content}
            </Stack>
          </Tabs.Panel>
        ))}
      </Tabs>
    </>
  )
}

/** Loading / failed-to-load state of a detail page, with the way back. */
export function DetailPageLoading({
  backTo,
  backLabel,
  error
}: {
  backTo: string
  backLabel: string
  error: string | null
}) {
  return (
    <>
      <Text fz="sm" mb="md">
        <Link to={backTo}>← {backLabel}</Link>
      </Text>
      {error ? (
        <Alert color="red" variant="light" radius="sm">
          {error}
        </Alert>
      ) : (
        <Text c="dimmed">Loading…</Text>
      )}
    </>
  )
}

/** The save row of a tab's form: says when there is something to save. */
export function SaveBar({
  dirty,
  busy,
  disabled,
  onSave,
  onReset,
  label = 'Save'
}: {
  dirty: boolean
  busy: boolean
  disabled?: boolean
  onSave: () => void
  onReset: () => void
  label?: string
}) {
  return (
    <Group justify="flex-end" gap="sm">
      {dirty && (
        <>
          <Text fz="xs" c="dimmed">
            Unsaved changes
          </Text>
          <Button variant="subtle" size="compact-sm" onClick={onReset} disabled={busy}>
            Discard
          </Button>
        </>
      )}
      <Button onClick={onSave} loading={busy} disabled={!dirty || disabled}>
        {label}
      </Button>
    </Group>
  )
}
