import { type CSSProperties, useState } from 'react'
import { useMascotPresence, useNoMascotOnPage } from './mascot-presence'

/**
 * Stack, the ctxlayer character, as a chunky pixel sprite: the logo's
 * three layers as one block split by two V-shaped stripes, with eyes on the top layer, two arms and
 * two legs. It is NOT the logo — the brand mark (`brand-mark.tsx`) stays
 * as it is in the header and on sign-in — it turns up where the app
 * waits on someone or has nothing to show.
 *
 * Drawn on a 16×17 grid, one <rect> per run of pixels. Colours and the
 * (stepped, slow) motion live in `index.css`; it is still under
 * prefers-reduced-motion. Pick a `size` that is a multiple of 16 so every
 * pixel lands on a whole number of screen pixels.
 *
 * Moods say what the page is doing, not how it feels:
 *   idle    — at rest; blinks, looks around now and then
 *   waiting — your move: kicks its legs and watches the field it sits on
 *   loading — looks from side to side while something is fetched
 *   empty   — eyes closed: nothing here (yet)
 *   error   — big teary eyes, a pout, flapping arms: something failed
 *   happy   — smiling, waving: done / all caught up
 *   tickled — wide eyes, a grin, wriggling: someone is hovering over it
 */
export type MascotMood = 'idle' | 'waiting' | 'loading' | 'empty' | 'error' | 'happy' | 'tickled'

const W = 16
const H = 17
/** `size` is the height of the top 16 rows; the feet hang one row below that. */
const UNIT = 16

/** [x, y, width, height] in grid pixels. */
type Px = readonly [number, number, number, number]

const rects = (list: readonly Px[]) =>
  list.map(([x, y, w, h]) => <rect key={`${x}-${y}`} x={x} y={y} width={w} height={h} />)

/** The head slopes like the top of the logo's diamond: two in for each row up. */
const BODY: Px[] = [
  [6, 0, 4, 1],
  [4, 1, 8, 1],
  [3, 2, 10, 12]
]
/**
 * The two darker stripes that split the body into the logo's three
 * layers. Each is the logo's chevron in pixels: it runs the full width
 * and drops one pixel for every two it goes in, to a point in the middle.
 * The second sits right under the first, two pixels of body between them.
 */
const chevron = (y: number): Px[] => [
  [3, y, 2, 1],
  [11, y, 2, 1],
  [5, y + 1, 2, 1],
  [9, y + 1, 2, 1],
  [7, y + 2, 2, 1]
]
const STRIPES: Px[] = [...chevron(7), ...chevron(10)]

const LEG_L: Px[] = [[5, 13, 1, 4], [4, 16, 1, 1]]
const LEG_R: Px[] = [[10, 13, 1, 4], [11, 16, 1, 1]]
const ARM_DOWN_L: Px[] = [[2, 8, 1, 1], [1, 9, 1, 1]]
const ARM_DOWN_R: Px[] = [[13, 8, 1, 1], [14, 9, 1, 1]]

const FACES: Record<MascotMood, readonly Px[]> = {
  idle: [[5, 3, 1, 2], [10, 3, 1, 2]],
  waiting: [[5, 3, 1, 2], [10, 3, 1, 2]],
  loading: [[5, 3, 1, 2], [10, 3, 1, 2]],
  empty: [[4, 4, 2, 1], [10, 4, 2, 1]],
  // Cute-sad: big round eyes (they get a shine and a tear, below).
  error: [[4, 3, 2, 2], [10, 3, 2, 2]],
  // Surprised: eyes wide open and raised (they get a shine, below).
  tickled: [[4, 2, 2, 2], [10, 2, 2, 2]],
  happy: [[4, 4, 1, 1], [5, 3, 1, 1], [6, 4, 1, 1], [9, 4, 1, 1], [10, 3, 1, 1], [11, 4, 1, 1]]
}
const MOUTHS: Partial<Record<MascotMood, readonly Px[]>> = {
  // A small pout: flat on top, corners turned down.
  error: [[7, 5, 2, 1], [6, 6, 1, 1], [9, 6, 1, 1]],
  // A grin: corners up, flat underneath.
  tickled: [[6, 5, 1, 1], [9, 5, 1, 1], [7, 6, 2, 1]]
}

export function Mascot({
  size = 32,
  mood = 'idle',
  className,
  standIn = false
}: {
  /** Height in px without the feet (a multiple of 16 keeps the pixels crisp); the width follows. */
  size?: number
  mood?: MascotMood
  className?: string
  /** The stand-in on the user chip: it does not count as the page's mascot. */
  standIn?: boolean
}) {
  useMascotPresence(!standIn)
  const mouth = MOUTHS[mood]
  return (
    <svg
      className={`mascot mascot--${mood}${className ? ` ${className}` : ''}`}
      viewBox={`0 0 ${W} ${H}`}
      width={(size * W) / UNIT}
      height={(size * H) / UNIT}
      style={{ '--mascot-px': `${size / UNIT}px` } as CSSProperties}
      shapeRendering="crispEdges"
      aria-hidden="true"
    >
      {/* Legs first: the body covers the top of a leg that is pulled up. */}
      <g className="mascot-leg mascot-leg-l">{rects(LEG_L)}</g>
      <g className="mascot-leg mascot-leg-r">{rects(LEG_R)}</g>
      <g className="mascot-arm-down mascot-arm-l">{rects(ARM_DOWN_L)}</g>
      <g className="mascot-arm-down mascot-arm-r">{rects(ARM_DOWN_R)}</g>
      <g className="mascot-arm-up mascot-arm-l">{rects([[2, 7, 1, 1], [1, 6, 1, 1], [0, 5, 1, 1]])}</g>
      <g className="mascot-arm-up mascot-arm-r">{rects([[13, 7, 1, 1], [14, 6, 1, 1], [15, 5, 1, 1]])}</g>
      {rects(BODY)}
      <g className="mascot-gap">{rects(STRIPES)}</g>
      <g className="mascot-ink">
        <g className="mascot-gaze">
          <g className="mascot-eyes">{rects(FACES[mood])}</g>
        </g>
        {mouth && rects(mouth)}
      </g>
      {/* A highlight in each big eye; on an error, one tear that rolls down. */}
      {mood === 'error' && (
        <>
          <g className="mascot-shine">{rects([[4, 3, 1, 1], [10, 3, 1, 1]])}</g>
          <g className="mascot-tear">{rects([[11, 5, 1, 1]])}</g>
        </>
      )}
      {mood === 'tickled' && (
        <g className="mascot-shine">{rects([[4, 2, 1, 1], [10, 2, 1, 1]])}</g>
      )}
    </svg>
  )
}

/**
 * A mascot that is ticklish: at rest until the pointer is over it, then
 * wide-eyed, grinning and wriggling for as long as it stays there.
 */
export function TicklishMascot({ size, className }: { size?: number; className?: string }) {
  const [tickled, setTickled] = useState(false)
  return (
    <span
      className={`mascot-ticklish${className ? ` ${className}` : ''}`}
      style={{ '--mascot-px': `${(size ?? 32) / UNIT}px` } as CSSProperties}
      onPointerEnter={() => setTickled(true)}
      onPointerLeave={() => setTickled(false)}
    >
      <Mascot size={size} mood={tickled ? 'tickled' : 'idle'} />
    </span>
  )
}

/**
 * The mascot's default seat: on whatever `.mascot-perch` it is put in (the
 * user chip), but only while the page shows no mascot of its own.
 */
export function StandInMascot({ size = 20 }: { size?: number }) {
  const alone = useNoMascotOnPage()
  if (!alone) return null
  return <Mascot size={size} standIn className="mascot-perched mascot-stand-in" />
}

/**
 * The resting sprite as bare SVG groups in grid units, for an <svg> that
 * draws the mascot inside a picture of its own (the logo morph). It is not
 * a `.mascot`: it does not count as the page's mascot, and has no motion.
 */
export function MascotPixels() {
  return (
    <>
      <g className="mascot-pixels-body">
        {rects([...LEG_L, ...LEG_R, ...ARM_DOWN_L, ...ARM_DOWN_R, ...BODY])}
      </g>
      <g className="mascot-gap">{rects(STRIPES)}</g>
      <g className="mascot-ink">{rects(FACES.idle)}</g>
    </>
  )
}
