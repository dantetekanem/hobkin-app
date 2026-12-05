import { useId, useRef, type CSSProperties } from 'react'
import { Art, Layer } from './Layer.tsx'
import { useMoodPlay } from './mood-play.ts'
import type { CrabMood } from './pals.ts'
import type { ArtPoint } from './pets.ts'
import './hob.css'
import './gemini.css'

/**
 * The Gemini sparkle pal, drawn in hobkin's own 256-unit art square from -28, hovering right above the pets' ground
 * line (197.5) at about half hobkin's height. A smooth four-point Gemini star with a tiny companion twinkle beside it,
 * in Gemini's blue-violet gradient (`--hb-gemini` → `--hb-gemini-hi`).
 *
 * Like the crab (Crab.tsx) and face (Hob.tsx), it is a stack of HTML boxes so every motion runs on the compositor,
 * plays on mood changes and rests, and respects Still and reduced motion via `.hob`.
 */

const STAR_CENTER: ArtPoint = [96, 152]
const SPARK_CENTER: ArtPoint = [148, 114]

/** Same horizontal span as the crab, so pairs keep identical header and dock geometry. */
export const GEMINI_SPAN = { left: 20, right: 180 } as const

/** Main Gemini four-point star centered at (96, 152), radius ~44 units. */
const MAIN_STAR_D =
  'M96 106 C98 134 114 150 142 152 C114 154 98 170 96 198 C94 170 78 154 50 152 C78 150 94 134 96 106 Z'

/** Companion four-point mini-sparkle centered at (148, 114), radius ~17 units. */
const MINI_SPARK_D =
  'M148 97 C149 108 154 113 165 114 C154 115 149 120 148 131 C147 120 142 115 131 114 C142 113 147 108 148 97 Z'

export interface GeminiProps {
  mood?: CrabMood
  /** Rendered size of the art's square, in CSS pixels, as a Hob's size is. */
  size?: number
  /** Hold the pose, for good: no motion and no greeting. */
  still?: boolean
  /** Hold the mood's pose, while a greeting still plays. */
  resting?: boolean
  /** A new number plays the greeting again: the sparkle leans toward hobkin with a friendly shimmer. */
  greet?: number | null
  title?: string
}

export function Gemini({ mood = 'idle', size = 44, still = false, resting = false, greet = null, title }: GeminiProps) {
  const gradId = useId()
  const greetClass = greet === null ? 'hob-gemini-stand' : 'hob-gemini-greet'
  const ref = useRef<HTMLSpanElement | null>(null)
  useMoodPlay(ref, mood)

  return (
    <span
      ref={ref}
      className="hob hob-gemini"
      data-gemini={mood}
      data-still={still || undefined}
      data-rest={resting || undefined}
      role="img"
      aria-label={title ?? `Antigravity, ${mood}`}
      style={{ '--hob-size': `${size}px` } as CSSProperties}
    >
      <Layer key={greet ?? 'stand'} className={greetClass} at={STAR_CENTER}>
        <Layer className={`hob-gemini-star hob-g-${mood}`} at={STAR_CENTER}>
          <Art>
            <defs>
              <linearGradient id={gradId} x1="50" y1="106" x2="148" y2="196" gradientUnits="userSpaceOnUse">
                <stop offset="0%" stopColor="var(--hb-gemini)" />
                <stop offset="100%" stopColor="var(--hb-gemini-hi)" />
              </linearGradient>
            </defs>
            <path d={MAIN_STAR_D} fill={`url(#${gradId})`} />
          </Art>
          <Layer className="hob-gemini-spark" at={SPARK_CENTER}>
            <Art>
              <path d={MINI_SPARK_D} fill="var(--hb-gemini-hi)" />
            </Art>
          </Layer>
        </Layer>
      </Layer>
    </span>
  )
}
