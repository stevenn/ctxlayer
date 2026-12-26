import { useEffect, useRef } from 'react'
import { MascotPixels } from './mascot'

/**
 * The logo mark that turns into the mascot while `active` (the brand link
 * is hovered), and back when it is not. At rest it is the brand mark,
 * line for line: same geometry as `brand-mark.tsx`, drawn in the mascot's
 * grid units (half a logo unit) so the two shapes share one picture.
 *
 * The morph keeps the logo's two chevrons where they are: they are the
 * mascot's stripes already. The top diamond grows into the body around
 * them, then the smooth shape gives way to the pixel sprite. While it
 * plays, every other mascot on the page fades out (`.mascots-away`), so
 * there is one mascot in view.
 */
type Pt = readonly [number, number]

const LOGO = {
  body: [[8, 2.5], [10.5, 3.75], [13, 5], [10.5, 6.25], [8, 7.5], [5.5, 6.25], [3, 5], [5.5, 3.75]],
  upper: [[3, 7.5], [8, 10], [13, 7.5]],
  lower: [[3, 10], [8, 12.5], [13, 10]]
} satisfies Record<string, Pt[]>
const SPRITE = {
  body: [[8, 0.5], [12.4, 2.2], [12.5, 7.5], [12.5, 13.5], [8, 13.5], [3.5, 13.5], [3.5, 7.5], [3.6, 2.2]],
  upper: [[3.5, 7.5], [8, 9.75], [12.5, 7.5]],
  lower: [[3.5, 10.5], [8, 12.75], [12.5, 10.5]]
} satisfies Record<string, Pt[]>

const DURATION_MS = 650
const ease = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x))
const mix = (a: Pt[], b: Pt[], k: number) =>
  a
    .map(([x, y], i) => {
      const [bx, by] = b[i] ?? [x, y]
      return `${x + (bx - x) * k},${y + (by - y) * k}`
    })
    .join(' ')

export function BrandMorph({ size = 20, active }: { size?: number; active: boolean }) {
  const svg = useRef<SVGSVGElement>(null)
  const progress = useRef(0)

  useEffect(() => {
    const root = svg.current
    if (!root) return
    const q = (name: string) => root.querySelector(`[data-part="${name}"]`) as SVGElement
    const draw = (t: number) => {
      const shape = ease(t / 0.65)
      const pixels = ease((t - 0.65) / 0.35)
      q('body').setAttribute('points', mix(LOGO.body, SPRITE.body, shape))
      q('body').setAttribute('fill-opacity', String(ease(t / 0.4)))
      for (const part of ['upper', 'lower'] as const) {
        const points = mix(LOGO[part], SPRITE[part], shape)
        q(part).setAttribute('points', points)
        q(`${part}-dark`).setAttribute('points', points)
        q(`${part}-dark`).setAttribute('opacity', String(ease((t - 0.15) / 0.45)))
      }
      q('smooth').setAttribute('opacity', String(1 - pixels))
      q('pixels').setAttribute('opacity', String(pixels))
    }
    const target = active ? 1 : 0
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      progress.current = target
      draw(target)
      return
    }
    let frame = 0
    let last = performance.now()
    const step = (now: number) => {
      const delta = (now - last) / DURATION_MS
      last = now
      const t = active
        ? Math.min(1, progress.current + delta)
        : Math.max(0, progress.current - delta)
      progress.current = t
      draw(t)
      if (t !== target) frame = requestAnimationFrame(step)
    }
    frame = requestAnimationFrame(step)
    return () => cancelAnimationFrame(frame)
  }, [active])

  // One mascot in view: the others step aside while this one is out.
  useEffect(() => {
    if (!active) return
    document.documentElement.classList.add('mascots-away')
    return () => document.documentElement.classList.remove('mascots-away')
  }, [active])

  return (
    <svg
      ref={svg}
      className="brand-mark brand-morph"
      viewBox="2 1.5 12 12"
      width={size}
      height={size}
      aria-hidden="true"
    >
      <g data-part="smooth" fill="none" strokeWidth={1} strokeLinecap="round" strokeLinejoin="round">
        <polygon
          data-part="body"
          points={mix(LOGO.body, LOGO.body, 0)}
          fill="currentColor"
          fillOpacity={0}
          stroke="currentColor"
        />
        <polyline data-part="upper" points={mix(LOGO.upper, LOGO.upper, 0)} stroke="currentColor" />
        <polyline data-part="lower" points={mix(LOGO.lower, LOGO.lower, 0)} stroke="currentColor" />
        <polyline data-part="upper-dark" className="brand-morph-stripe" opacity={0} />
        <polyline data-part="lower-dark" className="brand-morph-stripe" opacity={0} />
      </g>
      <g data-part="pixels" shapeRendering="crispEdges" opacity={0}>
        <MascotPixels />
      </g>
    </svg>
  )
}
