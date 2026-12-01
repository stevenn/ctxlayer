import { describe, it, expect } from 'vitest'
import {
  SERVER_INSTRUCTIONS,
  alertBudget,
  composeInstructions,
  staticInstructions,
  guidanceBudget,
  INSTRUCTIONS_CLIENT_CAP,
  STATIC_INSTRUCTIONS_BUDGET,
  GUIDANCE_BUDGET,
  MAX_GATEWAY_ALIAS
} from './server-instructions'
import { connectionAlert, upstreamGuidance, type UpstreamUserContext } from './catalogue-views'
import type { UpstreamServerRow } from '../db/queries/upstreams'
import type { SkillForUpstreamRow } from '../db/queries/skill-attachments'

const row = (id: string, slug: string): UpstreamServerRow => ({ id, slug }) as UpstreamServerRow
const skill = (slug: string): SkillForUpstreamRow =>
  ({ tool_name: '', slug, title: slug }) as SkillForUpstreamRow

// The shape of the reference deploy: two upstreams carrying three
// whole-upstream skills between them.
function realisticGuidance(): string {
  const ctx: UpstreamUserContext = {
    rows: [row('u1', 'up-driver'), row('u2', 'up-sentry')],
    skillsByUpstream: new Map([
      ['u1', [skill('sk-driver-ai-planning-skill'), skill('sk-driver-ai-research-skill')]],
      ['u2', [skill('sk-sentry-time-window-queries')]]
    ]),
    docsByUpstream: new Map()
  }
  return upstreamGuidance(ctx, GUIDANCE_BUDGET)
}

describe('server instructions size budget', () => {
  it('keeps the static block under its budget', () => {
    expect(SERVER_INSTRUCTIONS.length).toBeLessThanOrEqual(STATIC_INSTRUCTIONS_BUDGET)
  })

  it('keeps the native-skills variant under the same budget, at the max alias', () => {
    const native = staticInstructions('x'.repeat(MAX_GATEWAY_ALIAS), true)
    expect(native.length).toBeLessThanOrEqual(STATIC_INSTRUCTIONS_BUDGET)
    expect(native).toContain('in your skill list')
    expect(native).not.toContain('check its `attached_skills`')
    expect(guidanceBudget('x', 0, true)).toBe(
      INSTRUCTIONS_CLIENT_CAP - staticInstructions('x', true).length
    )
  })

  it('fits guidance + static under the client truncation cap', () => {
    const composed = composeInstructions({ guidance: realisticGuidance() })
    expect(composed.length).toBeLessThanOrEqual(INSTRUCTIONS_CLIENT_CAP)
  })

  it('fits under the cap for ANY attachment count (guidance collapses)', () => {
    // Way past any realistic org: 40 upstreams, 5 whole-upstream skills each.
    const rows = Array.from({ length: 40 }, (_, i) => row(`u${i}`, `up-server-number-${i}`))
    const skillsByUpstream = new Map(
      rows.map((r) => [
        r.id,
        Array.from({ length: 5 }, (_, j) => skill(`sk-${r.slug}-playbook-${j}`))
      ])
    )
    const guidance = upstreamGuidance(
      { rows, skillsByUpstream, docsByUpstream: new Map() },
      GUIDANCE_BUDGET
    )
    const composed = composeInstructions({ guidance })
    expect(composed.length).toBeLessThanOrEqual(INSTRUCTIONS_CLIENT_CAP)
    // Some upstreams are named, the rest collapse to the structured pointer.
    expect(guidance).toContain('- `up-server-number-0`:')
    expect(guidance).toContain('check `list_upstreams.attached_skills`.')
  })
})

describe('gateway alias', () => {
  it('weaves the alias into the static block opening', () => {
    expect(staticInstructions('Northwind MCP')).toContain(
      'ctxlayer — the gateway your org calls "Northwind MCP" — is'
    )
  })

  it('is the plain static block for empty/blank alias', () => {
    expect(staticInstructions()).toBe(SERVER_INSTRUCTIONS)
    expect(staticInstructions('   ')).toBe(SERVER_INSTRUCTIONS)
  })

  it('stays under the static budget even at the max alias length', () => {
    const worst = staticInstructions('x'.repeat(MAX_GATEWAY_ALIAS + 100))
    expect(worst.length).toBeLessThanOrEqual(STATIC_INSTRUCTIONS_BUDGET)
  })

  it('fits alias + realistic guidance under the client cap (alias-aware budget)', () => {
    const alias = 'x'.repeat(MAX_GATEWAY_ALIAS)
    const ctx: UpstreamUserContext = {
      rows: [row('u1', 'up-driver'), row('u2', 'up-sentry')],
      skillsByUpstream: new Map([
        ['u1', [skill('sk-driver-ai-planning-skill'), skill('sk-driver-ai-research-skill')]],
        ['u2', [skill('sk-sentry-time-window-queries')]]
      ]),
      docsByUpstream: new Map()
    }
    const guidance = upstreamGuidance(ctx, guidanceBudget(alias))
    expect(composeInstructions({ guidance, alias }).length).toBeLessThanOrEqual(
      INSTRUCTIONS_CLIENT_CAP
    )
  })
})

describe('composeInstructions', () => {
  it('is the bare static block when the user has no attachments', () => {
    expect(composeInstructions({})).toBe(SERVER_INSTRUCTIONS)
  })

  it('puts guidance BEFORE the static block', () => {
    const guidance = realisticGuidance()
    const composed = composeInstructions({ guidance })
    expect(composed.startsWith(guidance)).toBe(true)
    expect(composed.endsWith(SERVER_INSTRUCTIONS)).toBe(true)
    // The playbook lines must sit inside the client-visible window even
    // if a client cuts at the cap.
    expect(composed.indexOf('sk-driver-ai-planning-skill')).toBeLessThan(
      INSTRUCTIONS_CLIENT_CAP
    )
  })
})

describe('connection alert in the instructions', () => {
  const dead = (ids: string[]) =>
    new Map(ids.map((id) => [id, { present: true, needsReauth: true }]))

  it('leads the block, ahead of the playbook guidance', () => {
    const rows = [row('u1', 'up-driver'), row('u2', 'up-sentry')]
    const alert = connectionAlert(
      { rows, creds: dead(['u2']), upstreamsUrl: 'https://x.test/app/upstreams' },
      alertBudget()
    )
    const guidance = realisticGuidance()
    const composed = composeInstructions({ alert, guidance })
    expect(composed.startsWith(alert)).toBe(true)
    expect(composed.indexOf(alert)).toBeLessThan(composed.indexOf(guidance))
    expect(alert).toContain('up-sentry')
    expect(alert).toContain('https://x.test/app/upstreams')
  })

  it('still fits alert + guidance + static under the client cap', () => {
    // 12 dead upstreams and a full playbook set — the worst realistic case.
    const rows = Array.from({ length: 12 }, (_, i) => row(`u${i}`, `up-server-number-${i}`))
    const alert = connectionAlert(
      {
        rows,
        creds: dead(rows.map((r) => r.id)),
        upstreamsUrl: 'https://ctxlayer.example.com/app/upstreams'
      },
      alertBudget()
    )
    const guidance = upstreamGuidance(
      {
        rows,
        skillsByUpstream: new Map(rows.map((r) => [r.id, [skill(`sk-${r.slug}-playbook`)]])),
        docsByUpstream: new Map()
      },
      guidanceBudget(undefined, alert.length)
    )
    expect(alert.length).toBeLessThanOrEqual(alertBudget())
    expect(composeInstructions({ alert, guidance }).length).toBeLessThanOrEqual(
      INSTRUCTIONS_CLIENT_CAP
    )
  })

  it('is empty when every connected upstream is healthy', () => {
    const rows = [row('u1', 'up-driver')]
    const creds = new Map([['u1', { present: true, needsReauth: false }]])
    expect(
      connectionAlert({ rows, creds, upstreamsUrl: 'https://x.test/app/upstreams' }, alertBudget())
    ).toBe('')
  })
})
