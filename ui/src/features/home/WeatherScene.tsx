import type { CSSProperties, ReactNode } from 'react'
import { cn } from '@/lib/utils.ts'

const skies = new Map([
  ['Clear', 'sun'], ['Clear night', 'moon'], ['Mostly clear', 'partly'], ['Partly cloudy', 'partly'],
  ['Mostly clear night', 'night-cloud'], ['Partly cloudy night', 'night-cloud'], ['Overcast', 'cloud'], ['Fog', 'fog'], ['Drizzle', 'drizzle'],
  ['Rain', 'rain'], ['Showers', 'rain'], ['Snow', 'snow'], ['Snow showers', 'snow'], ['Thunderstorm', 'storm'],
])

const cloud = 'M14 26a6 6 0 0 1 1-12 9 9 0 0 1 17-1 7 7 0 1 1 1 13Z'

/** The miniature's drawing, in the units its parts are drawn in. Its stage keeps this shape. */
const WIDE = 52
const HIGH = 38
/** How far the sun's rays reach from its middle, round ends included. */
const REACH = 13

const LINES = { fill: 'none', strokeWidth: 1.5, strokeLinecap: 'round' } as const

/**
 * One layer of the miniature, over the whole of it. Each part that moves has a layer of its own, so it moves as a box of
 * the page, which WebKit runs on the compositor: a part inside an SVG that moves is restyled and drawn again on the main
 * thread every frame (spec 052, A6). The layers stack in the order the parts were drawn in.
 */
function Layer({ className, style, children }: { className?: string; style?: CSSProperties; children: ReactNode }) {
  return (
    <svg viewBox={`0 0 ${WIDE} ${HIGH}`} className={cn('absolute inset-0 size-full overflow-visible', className)} style={style} {...LINES}>
      {children}
    </svg>
  )
}

/** The sun turns about its middle, so its layer is the square around it. Its disc looks the same at every turn. */
function Sun({ x, y }: { x: number; y: number }) {
  const box: CSSProperties = {
    left: `${((x - REACH) / WIDE) * 100}%`,
    top: `${((y - REACH) / HIGH) * 100}%`,
    width: `${((2 * REACH) / WIDE) * 100}%`,
    height: `${((2 * REACH) / HIGH) * 100}%`,
  }
  return (
    <svg viewBox={`${-REACH} ${-REACH} ${2 * REACH} ${2 * REACH}`} className="sky-rays absolute overflow-visible" style={box} stroke="var(--hb-sun)" {...LINES}>
      <circle r="6" fill="currentColor" className="text-sun/30" />
      {Array.from({ length: 8 }, (_, i) => <path key={i} d="M0 -9v-3" transform={`rotate(${i * 45})`} />)}
    </svg>
  )
}

/** A decorative miniature; the condition beside the temperature is the accessible reading. */
export function WeatherScene({ condition }: { condition: string }) {
  const sky = skies.get(condition)
  if (!sky) return null
  const clear = sky === 'sun' || sky === 'moon'
  return (
    <span aria-hidden="true" data-sky={sky} className="home-weather ml-auto flex h-9 w-14 shrink-0 justify-center self-center">
      <span className="relative aspect-[52/38] h-full shrink-0">
        {(sky === 'sun' || sky === 'partly') && (clear ? <Sun x={26} y={19} /> : <Sun x={33} y={12} />)}
        {(sky === 'moon' || sky === 'night-cloud') && (
          <Layer className="sky-drift"><path d="M33 4a11 11 0 1 0 8 17A12 12 0 0 1 33 4Z" stroke="var(--hb-sun)" fill="var(--hb-surface)" /></Layer>
        )}
        {sky === 'cloud' && <Layer><path d={cloud} transform="translate(12 1) scale(.85)" fill="var(--hb-border)" /></Layer>}
        {!clear && <Layer className="sky-drift"><path d={cloud} stroke="var(--hb-muted)" fill="var(--hb-surface)" /></Layer>}
        {sky === 'fog' && <Layer className="sky-drift"><path d="M9 30h19m-10 4h20" stroke="var(--hb-muted)" /></Layer>}
        {(sky === 'rain' || sky === 'drizzle' || sky === 'snow') && [16, 24, 32].map((x, i) => (
          <Layer key={x} className="sky-fall" style={{ animationDelay: `${i * -0.37}s` }}>
            {sky === 'snow' ? <circle cx={x} cy="30" r="1.5" fill="var(--hb-muted)" /> : <path d={`M${x} 29l-2 ${sky === 'rain' ? 4 : 2}`} stroke="var(--hb-muted)" />}
          </Layer>
        ))}
        {sky === 'storm' && <Layer><path d="m26 23-5 8h5l-2 6 9-11h-6l3-3Z" fill="var(--hb-sun)" /></Layer>}
      </span>
    </span>
  )
}
