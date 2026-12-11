import { memo, useEffect, useMemo, useRef, useState, type CSSProperties, type RefObject } from 'react'
import { useBlinks } from './blink.ts'
import { faceMotion } from './face-motion.ts'
import { Art, pivot, VIEW_BOX } from './Layer.tsx'
import { useMoodPlay } from './mood-play.ts'
import { MOODS, MOOD_LAYERS, type Mood, type Piece } from './moods.tsx'
import { ART_BOX, BODY_PATH, FEET, drawingOf, isPet, type ArtPoint, type Pet, type PetChoice } from './pets.ts'
import { PetLayers } from './PetPart.tsx'
import { petKey, type PetDesign } from './custom-pet.ts'
import { usePetChoice, usePetDesign } from './use-pet.ts'
import { FaceReactions, type AppReaction } from './reactions.ts'
import './hob.css'

export interface HobProps {
  mood?: Mood
  /** Which pet to draw. Defaults to the one chosen in Settings. 'none' draws the empty outline the Settings tile previews. */
  pet?: PetChoice
  design?: PetDesign
  /** Rendered size in CSS pixels. The art is square. */
  size?: number
  /** Color behind the avatar, used to outline parts drawn over the body. Defaults to the page background. */
  stage?: string
  /** Body color, for the small faces that stand for delegated agents. With No Pet chosen, a face given a tint is a dot in this color. */
  tint?: string
  /** Eye color. hobkin's own eyes are yellow. An agent's are the color behind it, so they read on any hue. */
  eye?: string
  /** Hold the pose: no motion, not even when the mood changes. */
  still?: boolean
  /** Element the pointer is tracked in. The eyes follow the pointer while it is inside. */
  followWithin?: RefObject<HTMLElement | null>
  className?: string
  title?: string
}

/** The middle of the round eyes, which most moods' look and blink scale about. */
const EYES_AT: ArtPoint = [100, 138]

/**
 * The hobkin character, drawn as the chosen pet, every mood from hobkin's own art. The face is a stack of HTML boxes,
 * each with one SVG, so every play moves a box on the compositor. It plays its mood's motion when the mood changes, for
 * about two seconds, and then rests (mood-play.ts). A small face holds its parts and moves as a whole (face-motion.ts).
 */
export const Hob = memo(function Hob({ mood = 'idle', pet, design: preview, size = 44, stage, tint, eye, still = false, followWithin, className, title }: HobProps) {
  const art = drawings.get(mood)!
  const chosen = usePetChoice()
  const followRef = useEyeFollow(followWithin)
  const faceRef = useRef<HTMLSpanElement | null>(null)
  useMoodPlay(faceRef, mood)
  const shown = preview ? petKey(preview) : pet ?? chosen
  const saved = usePetDesign(shown)
  const design = preview ?? saved
  const style = { '--hob-stage': stage, '--hob-mark': tint ?? design?.color, '--hob-eye': eye ?? design?.eyes } as CSSProperties
  const drawing = drawingOf({ choice: chosen, pet: preview ? shown : pet, tint })
  const motion = faceMotion({ size, mood, still })
  // Only a face that moves its parts (40 px or more, not still) blinks, and only in a mood that blinks.
  const mayBlink = drawing === 'pet' && motion.parts && Boolean(art.blink)
  useBlinks(faceRef, mayBlink)

  if (drawing === 'nothing') return null

  if (drawing === 'dot' || drawing === 'outline') {
    // The same box as the pet, so rows keep their alignment. The dot is centred between the pet's mark box and the art's.
    return (
      <svg
        className={['hob', className].filter(Boolean).join(' ')}
        data-pet={drawing === 'dot' ? 'dot' : 'none'}
        width={size}
        height={size}
        viewBox="-28 -28 256 256"
        role="img"
        aria-label={title ?? (drawing === 'dot' ? 'agent' : 'No Pet')}
        style={style}
      >
        {drawing === 'dot' ? (
          <circle className="hob-fm" cx="100" cy="106" r="56" />
        ) : (
          <circle cx="100" cy="125" r="60" fill="none" stroke="currentColor" strokeOpacity="0.45" strokeWidth="5" strokeDasharray="3 14" strokeLinecap="round" />
        )}
      </svg>
    )
  }

  return (
    <span
      ref={faceRef}
      className={['hob', className].filter(Boolean).join(' ')}
      data-mood={mood}
      data-pet={shown}
      data-still={still || undefined}
      data-held={!motion.parts || undefined}
      data-whole={motion.whole ?? undefined}
      role="img"
      aria-label={title ?? `hobkin, ${mood}`}
      style={{ ...style, '--hob-size': `${size}px` } as CSSProperties}
    >
      <span className={`hob-layer hob-body hob-m-${mood}`}>
        <PetBody pet={isPet(shown) ? shown : 'ears'} design={design} />
        <span ref={followRef} className="hob-layer hob-follow">
          {art.eyes}
        </span>
      </span>
      {art.extras}
    </span>
  )
})

/** The same pet keeps its body when the mood changes. Color and motion come from the enclosing layers. */
const PetBody = memo(function PetBody({ pet, design }: { pet: Pet; design?: PetDesign }) {
  return (
    <>
      {/* The pet's part goes behind the body, so it can turn about its base without a gap. */}
      <PetLayers pet={pet} design={design} />
      <Art>
        {FEET.map((foot) => (
          <ellipse key={foot.cx} className="hob-fm" {...foot} />
        ))}
        <path className="hob-fm" d={design?.body ?? BODY_PATH} />
      </Art>
    </>
  )
})

/** Share the immutable artwork, not the DOM or refs. Each mood keeps its key so its animation starts afresh. */
const drawings = new Map(MOODS.map(mood => {
  const art = MOOD_LAYERS[mood]
  const origin = pivot(art.eyesAt ?? EYES_AT)
  const eyes = (
    <span key={mood} className={['hob-layer hob-look hob-part', art.look].filter(Boolean).join(' ')} style={origin}>
      <span className={['hob-layer hob-blink', art.blink].filter(Boolean).join(' ')} style={{ ...origin, opacity: art.eyesOpacity }}>
        {drawPieces(art.eyes)}
      </span>
    </span>
  )
  const extras = art.extras ? <span key={mood} className="hob-layer hob-part">{drawPieces(art.extras)}</span> : null
  return [mood, { eyes, extras, blink: art.blink }] as const
}))

/** A mood's pieces in the order they were drawn: a piece that moves in a box of its own, a still one as plain art. */
function drawPieces(pieces: readonly Piece[]) {
  return pieces.map((piece, index) =>
    piece.loop ? (
      <span key={index} className={`hob-layer ${piece.loop}`} style={piece.at && pivot(piece.at)}>
        <svg viewBox={VIEW_BOX}>{piece.art}</svg>
      </span>
    ) : (
      <svg key={index} viewBox={VIEW_BOX}>{piece.art}</svg>
    ),
  )
}

/** A share of the face's box, in percent, for one unit of the art. */
const UNIT = 100 / ART_BOX.size

/**
 * Moves the eyes toward the pointer. The transform is set on the element itself, not through a
 * variable on a parent, so only this one box moves as the pointer moves.
 */
function useEyeFollow(within?: RefObject<HTMLElement | null>) {
  const ref = useRef<HTMLSpanElement | null>(null)

  useEffect(() => {
    const area = within?.current
    const eyes = ref.current
    if (!area || !eyes) return
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return

    let frame = 0
    let x = 0
    let y = 0
    const apply = () => {
      frame = 0
      // At most 7 units across and 5 down, as shares of the face's box.
      eyes.style.transform = `translate(${(x * 7 * UNIT).toFixed(3)}%, ${(y * 5 * UNIT).toFixed(3)}%)`
    }
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(apply)
    }
    const onMove = (event: PointerEvent) => {
      const box = eyes.closest('.hob')?.getBoundingClientRect()
      if (!box) return
      // Full deflection is reached a few avatar-widths away, so nearby movement still reads.
      const reach = Math.max(box.width * 4, 160)
      x = clamp((event.clientX - (box.left + box.width / 2)) / reach)
      y = clamp((event.clientY - (box.top + box.height / 2)) / reach)
      schedule()
    }
    const onLeave = () => {
      x = 0
      y = 0
      schedule()
    }

    area.addEventListener('pointermove', onMove)
    area.addEventListener('pointerleave', onLeave)
    return () => {
      area.removeEventListener('pointermove', onMove)
      area.removeEventListener('pointerleave', onLeave)
      if (frame) cancelAnimationFrame(frame)
      eyes.style.transform = ''
    }
  }, [within])

  return ref
}

function clamp(value: number) {
  return Math.max(-1, Math.min(1, value))
}

export interface HobReactions {
  /** The mood to draw now: a pointer reaction while one plays, otherwise the app's mood. */
  mood: Mood
  handlers: {
    onClick: () => void
    onPointerEnter: () => void
    onPointerLeave: () => void
  }
}

/**
 * Layers pointer reactions (wake, poke, rub) over the mood the app asks for.
 * `appMood` is what hobkin reports. `lasting` marks sleep, which holds until the user wakes the face.
 */
export function useHobReactions(appMood: Mood, { lasting = false, onWake }: { lasting?: boolean; onWake?: () => void } = {}): HobReactions {
  const app = useRef<AppReaction | null>(null)
  // One object per sleep, so the face can tell the sleep it woke from apart from a new one.
  if (!app.current || app.current.mood !== appMood || Boolean(app.current.lasting) !== lasting) {
    app.current = { mood: appMood, lasting }
  }
  const wake = useRef(onWake)
  wake.current = onWake

  const face = useMemo(() => new FaceReactions({ reaction: () => app.current, onWake: () => wake.current?.() }), [])
  const [, redraw] = useState(0)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  const refresh = () => {
    clearTimeout(timer.current)
    const shown = face.shown()
    if (shown) timer.current = setTimeout(refresh, shown.endsIn + 1)
    redraw((count) => count + 1)
  }
  useEffect(() => () => clearTimeout(timer.current), [])

  const shown = face.shown()
  const awake = face.current()
  const mood = shown?.mood ?? awake?.mood ?? 'idle'

  return {
    mood,
    handlers: {
      onClick: () => {
        face.click()
        refresh()
      },
      onPointerEnter: () => {
        if (face.hover(true)) refresh()
      },
      onPointerLeave: () => {
        face.hover(false)
      },
    },
  }
}
