import { useEffect, useState } from 'react'
import {
  Avatar,
  Menu,
  SegmentedControl,
  UnstyledButton,
  useMantineColorScheme,
  type MantineColorScheme
} from '@mantine/core'
import type { MeResponse, VersionResponse } from '@ctxlayer/shared'
import { fetchVersion } from '../lib/api'
import { personLabel } from '../lib/person'

const THEMES: { value: MantineColorScheme; label: string }[] = [
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
  { value: 'auto', label: 'Auto' }
]

/** Who is signed in, at the foot of the sidebar: the theme, the version and signing out. */
export function UserMenu({ me, onSignOut }: { me: MeResponse; onSignOut: () => void }) {
  const { colorScheme, setColorScheme } = useMantineColorScheme()
  const name = personLabel({ id: me.id, email: me.email, name: me.name ?? null })
  return (
    <Menu position="top-start" width={240} radius="lg" shadow="md">
      <Menu.Target>
        <UnstyledButton className="user-chip" aria-label={`Account: ${me.email}`}>
          <Avatar name={name} color="gray" size={30} radius="50%" aria-hidden />
          <span className="user-chip-text">
            <span>{name}</span>
            <span className="text-dim">{me.role}</span>
          </span>
        </UnstyledButton>
      </Menu.Target>
      <Menu.Dropdown>
        <Menu.Label style={{ overflowWrap: 'anywhere' }}>{me.email}</Menu.Label>
        <SegmentedControl
          fullWidth
          size="xs"
          m={4}
          aria-label="Theme"
          value={colorScheme}
          onChange={(v) => setColorScheme(v as MantineColorScheme)}
          data={THEMES}
        />
        <Menu.Divider />
        <Menu.Item onClick={onSignOut}>Sign out</Menu.Item>
        <Menu.Divider />
        <AppVersion />
      </Menu.Dropdown>
    </Menu>
  )
}

// Build-provenance stamp. Reads /api/version (injected at deploy time) so each
// environment/tenant advertises exactly which commit it runs — we never
// auto-upgrade, so this is the truth signal. Best-effort: a failed fetch or a
// local `bun run dev` (empty sha) shows `local`.
function AppVersion() {
  const [v, setV] = useState<VersionResponse | null>(null)
  useEffect(() => {
    const ctrl = new AbortController()
    fetchVersion(ctrl.signal).then(
      (res) => {
        if (!ctrl.signal.aborted) setV(res)
      },
      () => {
        /* version stamp is best-effort — ignore failures */
      }
    )
    return () => ctrl.abort()
  }, [])
  const sha = v?.gitSha?.trim()
  const date = v?.builtAt ? v.builtAt.slice(0, 10) : ''
  const label = sha ? (date ? `${sha} · ${date}` : sha) : 'local'
  return (
    <div className="app-version" title={v?.builtAt || 'local build'}>
      {label}
    </div>
  )
}
