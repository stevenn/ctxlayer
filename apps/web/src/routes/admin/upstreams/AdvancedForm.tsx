import { useEffect, useMemo, useState } from 'react'
import { Group, NumberInput, Stack, Text, Textarea, TextInput } from '@mantine/core'
import type { AdminUpstreamRow, UpdateUpstreamRequest, UpstreamAuthConfig } from '@ctxlayer/shared'
import { Section } from '../../../components/admin-bits'
import { SaveBar } from '../../../components/detail-page'

// The form edits seconds / KB; the wire format is ms / bytes. Blank or
// non-positive ⇒ undefined ⇒ the upstream falls back to the global default.
function msToSec(ms?: number): number | '' {
  return ms == null ? '' : Math.round(ms / 1000)
}
function bytesToKb(b?: number): number | '' {
  return b == null ? '' : Math.round(b / 1024)
}
function secToMs(v: number | ''): number | undefined {
  return v === '' || v <= 0 ? undefined : Math.round(v * 1000)
}
function kbToBytes(v: number | ''): number | undefined {
  return v === '' || v <= 0 ? undefined : Math.round(v * 1024)
}
function textToAsyncTools(s: string): string[] | undefined {
  const list = s
    .split(',')
    .map((t) => t.trim())
    .filter(Boolean)
  return list.length > 0 ? list : undefined
}

// Extra headers: one `Name: value` per line; the wire format is
// `authConfig.http.extraHeaders`. Exported for the unit tests — the parse has
// real edges (a value may itself contain a colon, e.g. a URL) and this is the
// field that decides what credentials leave the building.
export function extraHeadersToText(headers?: Record<string, string>): string {
  return Object.entries(headers ?? {})
    .map(([name, value]) => `${name}: ${value}`)
    .join('\n')
}

/** Lines that carry no `Name: value` pair at all. Surfaced under the field. */
export function badHeaderLines(text: string): string[] {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '' && line.indexOf(':') <= 0)
}

export function textToExtraHeaders(text: string): Record<string, string> | undefined {
  const out: Record<string, string> = {}
  for (const line of text.split('\n')) {
    const trimmed = line.trim()
    // Split on the FIRST colon only: the value is frequently a URL.
    const sep = trimmed.indexOf(':')
    if (trimmed === '' || sep <= 0) continue
    const name = trimmed.slice(0, sep).trim()
    if (name) out[name] = trimmed.slice(sep + 1).trim()
  }
  return Object.keys(out).length > 0 ? out : undefined
}

interface AdvancedValues {
  headerName: string
  headerPrefix: string
  extraHeaders: string
  grantDays: number | ''
  callSec: number | ''
  maxCallSec: number | ''
  listSec: number | ''
  maxRespKb: number | ''
  asyncTools: string
}

function fromRow(row: AdminUpstreamRow): AdvancedValues {
  const c = row.authConfig
  return {
    headerName: c.http?.headerName ?? '',
    headerPrefix: c.http?.headerPrefix ?? '',
    extraHeaders: extraHeadersToText(c.http?.extraHeaders),
    grantDays: c.grantLifetimeDays ?? '',
    callSec: msToSec(c.timeouts?.callMs),
    maxCallSec: msToSec(c.timeouts?.maxCallMs),
    listSec: msToSec(c.timeouts?.listMs),
    maxRespKb: bytesToKb(c.maxResponseBytes),
    asyncTools: (c.asyncTools ?? []).join(', ')
  }
}

function httpConfig(v: AdvancedValues): UpstreamAuthConfig['http'] {
  const name = v.headerName.trim()
  const extraHeaders = textToExtraHeaders(v.extraHeaders)
  // Nothing configured ⇒ omit the block entirely and let the defaults apply.
  if (!name && v.headerPrefix === '' && !extraHeaders) return undefined
  return {
    headerName: name || 'Authorization',
    // NOT trimmed: 'Bearer ' is meaningless without its trailing space, and
    // '' is a deliberate value for a header that takes a bare token.
    headerPrefix: v.headerPrefix,
    ...(extraHeaders ? { extraHeaders } : {})
  }
}

const num = (v: number | string): number | '' => (typeof v === 'number' ? v : '')

/**
 * The settings most upstreams never need: how the credential is sent, how
 * long a sign-in lasts, time limits and slow tools. Saves only these keys of
 * the stored config; the Setup tab owns the rest.
 */
export function AdvancedForm({
  row,
  busy,
  onSave
}: {
  row: AdminUpstreamRow
  busy: boolean
  onSave: (patch: UpdateUpstreamRequest) => void
}) {
  const base = useMemo(() => fromRow(row), [row])
  const baseKey = JSON.stringify(base)
  const [v, setV] = useState<AdvancedValues>(base)
  // Keyed on the serialised fields (`base` is a new object on every reload).
  useEffect(() => setV(JSON.parse(baseKey)), [baseKey])
  const set = (patch: Partial<AdvancedValues>) => setV((cur) => ({ ...cur, ...patch }))
  const dirty = JSON.stringify(v) !== baseKey
  const isUserOauth = row.authStrategy === 'user_oauth'
  const badLines = badHeaderLines(v.extraHeaders)

  const save = () => {
    const timeouts = {
      callMs: secToMs(v.callSec),
      maxCallMs: secToMs(v.maxCallSec),
      listMs: secToMs(v.listSec)
    }
    const hasTimeout = Object.values(timeouts).some((t) => t !== undefined)
    onSave({
      authConfig: {
        ...row.authConfig,
        http: httpConfig(v),
        timeouts: hasTimeout ? timeouts : undefined,
        maxResponseBytes: kbToBytes(v.maxRespKb),
        asyncTools: textToAsyncTools(v.asyncTools),
        grantLifetimeDays:
          isUserOauth && v.grantDays !== '' && v.grantDays > 0 ? v.grantDays : undefined
      }
    })
  }

  return (
    <Stack gap="lg">
      <Section title="How the credential is sent">
        <Stack gap="xs">
          <Text fz="xs" c="dimmed">
            Leave both blank for the usual <code>Authorization: Bearer &lt;token&gt;</code>. The
            token itself is set on the Overview tab and is never shown here.
          </Text>
          <Group gap="xs" grow align="flex-start">
            <TextInput
              label="Header name"
              placeholder="Authorization"
              value={v.headerName}
              onChange={(e) => set({ headerName: e.currentTarget.value })}
            />
            <TextInput
              label="Prefix"
              placeholder="Bearer "
              value={v.headerPrefix}
              onChange={(e) => set({ headerPrefix: e.currentTarget.value })}
              description="Put in front of the token as typed — “Bearer ” needs its trailing space. Empty sends the bare token."
            />
          </Group>
          <Textarea
            label="Extra headers"
            placeholder="CF-Access-Client-Id: abc123.access"
            autosize
            minRows={2}
            value={v.extraHeaders}
            onChange={(e) => set({ extraHeaders: e.currentTarget.value })}
            error={
              badLines.length > 0 ? `Not a Name: value pair — ${badLines.join(', ')}` : undefined
            }
            description="One Name: value per line, sent on every call. For a server that wants more than one header — a Cloudflare Access service token needs CF-Access-Client-Id here and its secret as the token. Not encrypted: identifiers only, never a secret."
          />
        </Stack>
      </Section>

      {isUserOauth && (
        <Section title="How long a sign-in lasts">
          <NumberInput
            label="Days until users must sign in again"
            placeholder="unknown"
            description={
              row.observedGrantDays != null
                ? `ctxlayer has measured about ${row.observedGrantDays} days here and uses that instead of this field. A lifetime the provider reports itself beats both.`
                : 'Only for a provider that ends a sign-in a fixed number of days after it started, however often it is used (seen: Datadog 14, Linear 25, Sentry 30). Users then see an expiry date and a Renew button; agents get a warning in the last 3 days. Ignored once the provider reports its own expiry or ctxlayer has measured it.'
            }
            min={1}
            max={365}
            allowDecimal={false}
            value={v.grantDays}
            onChange={(val) => set({ grantDays: num(val) })}
          />
        </Section>
      )}

      <Section title="Time limits">
        <Stack gap="xs">
          <Text fz="xs" c="dimmed">
            Blank uses the defaults shown. A long call holds up the user's other tools while it
            runs, so raise these only where needed.
          </Text>
          <Group gap="xs" grow>
            <NumberInput
              label="Give up on a silent call after (s)"
              placeholder="150"
              min={1}
              value={v.callSec}
              onChange={(val) => set({ callSec: num(val) })}
            />
            <NumberInput
              label="Longest any call may run (s)"
              placeholder="300"
              min={1}
              value={v.maxCallSec}
              onChange={(val) => set({ maxCallSec: num(val) })}
            />
          </Group>
          <Group gap="xs" grow>
            <NumberInput
              label="Listing the tools may take (s)"
              placeholder="60"
              min={1}
              value={v.listSec}
              onChange={(val) => set({ listSec: num(val) })}
            />
            <NumberInput
              label="Largest answer (KB)"
              placeholder="256"
              min={1}
              value={v.maxRespKb}
              onChange={(val) => set({ maxRespKb: num(val) })}
            />
          </Group>
        </Stack>
      </Section>

      <Section title="Slow tools">
        <TextInput
          label="Tools to run in the background"
          placeholder="gather_task_context, get_code_map"
          value={v.asyncTools}
          onChange={(e) => set({ asyncTools: e.currentTarget.value })}
          description="Comma-separated tool names as the server calls them. Such a call returns a ticket at once and the agent collects the result with poll_task, so a tool that runs for minutes survives a client's request limit (Claude Desktop: about 3 minutes). Takes effect on the next MCP session."
        />
      </Section>

      <SaveBar
        dirty={dirty}
        busy={busy}
        disabled={badLines.length > 0}
        onSave={save}
        onReset={() => setV(base)}
      />
    </Stack>
  )
}
