/**
 * The camera over the graph, as motion values one open review holds (`useCamera.ts` hands them to React Flow): where the
 * graph is looked at, what covers the canvas, and the moves between places. Nothing here needs React, so a move can be
 * played by hand in a test.
 *
 * The camera glides straight. One eased progress carries the shot and the pulse along its wire. A new move starts
 * from the frame on screen and keeps only the speed toward the new place. The far look reads where a move lands,
 * decided as the move starts, never the zoom on the way.
 */
import { animate as play, motionValue, type MotionValue, type Transition } from 'motion/react'
import { dur } from '@/lib/motion.ts'
import type { WireCurve } from '../graph/wire-path.ts'
import { cameraFor, uncoveredArea, viewportFor, type Camera, type Cover, type Size, type Viewport } from './camera.ts'

/** The wire a move runs the pulse along. */
export interface Ride {
  curve: WireCurve
  reversed: boolean
}

export interface CameraRig {
  /** Where the graph sits right now. Overlays that follow the graph read this. */
  viewport: MotionValue<Viewport>
  /** How far along the current move the camera is, 0 to 1. The pulse on the wire reads this. */
  progress: MotionValue<number>
  /**
   * The zoom the camera lands at: a move's own, set as the move starts, or the one the reviewer's hand leaves. The far
   * look, a card showing only its name, reads this, so it is decided once for each move and never flips mid-flight.
   */
  landing: MotionValue<number>
  /** Pixels of the code panel on screen. The panel writes it and the uncovered area follows. */
  panel: MotionValue<number>
  /** Pixels of the steps panel on screen, at the left. Written by that panel. */
  side: MotionValue<number>
  /** Pixels the outline takes beside the steps panel (spec 053), 0 while it is closed. Written by the outline. */
  outline: MotionValue<number>
  /**
   * Pixels the proof beside the review takes at the right (spec 053), 0 while it is closed or covers the whole graph.
   * Written by the proof (`proof/ProofBeside.tsx`).
   */
  proof: MotionValue<number>
  /** The wire the current move runs the pulse along, or null. */
  ride(): Ride | null
  /**
   * The part of the canvas nothing covers, for a code panel of the given height and the given width covered at the left:
   * the steps panel and the outline, as they are on screen when none is given, and the proof at the right as it is.
   */
  area(panelHeight?: number, sideWidth?: number): ReturnType<typeof uncoveredArea>
  setCanvas(size: Size, cover: Cover): void
  /** A cut places the camera immediately. Continuous canvas resizing adjusts the destination of the existing ride. */
  goTo(target: Camera, options?: { ride?: Ride | null; cut?: boolean; resizing?: boolean; transition?: Transition }): void
  /** The reviewer moved the graph by hand: stop any travel and take the camera from where they left it. */
  takeFrom(viewport: Viewport): void
  current(): Camera
}

/** Drives one motion value: Motion in a review, by hand in a test. */
export type Animate = (value: MotionValue<number>, target: number, transition: Transition) => { stop(): void }

/**
 * Measure in visible screens, not graph units. One screen takes the usual travel time; longer trips get more
 * runway without turning a huge jump into a wait. A doubling of scale counts as one screen even with no pan.
 */
function cameraTween(from: Camera, to: Camera, area: Size, velocity: number): Transition {
  const zoom = (from.zoom + to.zoom) / 2
  const dx = (to.x - from.x) * zoom - ((to.offsetX ?? 0) - (from.offsetX ?? 0))
  const dy = (to.y - from.y) * zoom
  const screens = Math.hypot(dx / area.width, dy / area.height, Math.log2(to.zoom / from.zoom))
  const duration = Math.min(dur.travel + dur.panel, dur.panel + (dur.travel - dur.panel) * Math.sqrt(screens))
  // Cubic Hermite: at rest, accelerate for half the trip and decelerate for the other half.
  // Match the incoming speed on a retarget, bounded so even a very close destination never overshoots.
  const slope = Math.min(2, velocity * duration)
  return { type: 'tween', duration, ease: (t: number) => t * t * (3 - 2 * t) + slope * t * (1 - t) ** 2 }
}

/** Interpolate in screen space. Blending graph coordinates and zoom separately multiplies two
 * changing values in viewportFor, so a node can swing past its destination and then reverse. */
function glideAt(from: Camera, to: Camera, p: number): Camera {
  if (p === 0) return from
  if (p === 1) return to
  const zoom = from.zoom + (to.zoom - from.zoom) * p
  const position = (p * to.zoom) / zoom
  return {
    x: from.x + (to.x - from.x) * position,
    y: from.y + (to.y - from.y) * position,
    zoom,
    offsetX: (from.offsetX ?? 0) * (1 - p) + (to.offsetX ?? 0) * p,
  }
}

/**
 * How fast a new glide sets off, in progress per second: the speed the camera has across the graph, toward where it
 * goes now. Never backward, so a move that turns around sets off from rest.
 */
function setOff(speed: { x: number; y: number }, from: Camera, to: Camera): number {
  const [dx, dy] = [to.x - from.x, to.y - from.y]
  const length = dx * dx + dy * dy
  return length < 1 ? 0 : Math.max(0, (speed.x * dx + speed.y * dy) / length)
}

export function createCameraRig({ animate = play }: { animate?: Animate } = {}): CameraRig {
  const progress = motionValue(1)
  const camera = motionValue<Camera>({ x: 0, y: 0, zoom: 1 })
  const landing = motionValue(1)
  const panel = motionValue(0)
  const side = motionValue(0)
  const outline = motionValue(0)
  const proof = motionValue(0)
  // The canvas and what floats over it. A motion value, so a resize moves the graph like any other camera change.
  const room = motionValue<{ canvas: Size; cover: Cover }>({ canvas: { width: 800, height: 600 }, cover: { top: 0, bottom: 0 } })
  let glide = { from: camera.get(), to: camera.get() }
  let ride: Ride | null = null
  let running: { stop(): void } | null = null

  const area = (panelHeight = panel.get(), sideWidth = side.get() + outline.get()) => {
    const { canvas, cover } = room.get()
    return uncoveredArea(canvas, { top: cover.top, bottom: cover.bottom + panelHeight, left: sideWidth, right: proof.get() })
  }
  // The viewport follows the camera and everything that covers the canvas; the camera follows the glide's progress.
  const viewport = motionValue(viewportFor(camera.get(), area()))
  const place = () => viewport.set(viewportFor(camera.get(), area()))
  camera.on('change', place)
  panel.on('change', place)
  side.on('change', place)
  outline.on('change', place)
  proof.on('change', place)
  room.on('change', place)
  progress.on('change', (p) => camera.set(glideAt(glide.from, glide.to, p)))

  const stop = () => {
    running?.stop()
    running = null
  }
  /** Puts the camera somewhere at once, with nothing on its way. */
  const settle = (at: Camera) => {
    stop()
    ride = null
    glide = { from: at, to: at }
    progress.jump(1)
    camera.set(at)
  }

  return {
    viewport,
    progress,
    landing,
    panel,
    side,
    outline,
    proof,
    ride: () => ride,
    area,
    setCanvas: (canvas, cover) => room.set({ canvas, cover }),
    goTo: (target, { ride: wire = null, cut = false, resizing = false, transition } = {}) => {
      // Where the move lands decides the far look, before the move starts.
      landing.set(target.zoom)
      if (cut || (resizing && progress.get() === 1)) return settle(target)
      if (resizing) {
        // The frame already moves on its own spring. Keep the pulse and the remaining
        // travel; starting a new spring every resize frame would trail the window.
        glide.to = target
        return
      }
      const here = camera.get()
      // The speed it has now, across the graph: nothing once a glide has settled.
      // Convert between the old and new position slopes in glideAt when the zoom also changes.
      const pace = progress.get() === 1 ? 0 : progress.getVelocity() * (glide.from.zoom / here.zoom) * (glide.to.zoom / target.zoom)
      const speed = { x: (glide.to.x - glide.from.x) * pace, y: (glide.to.y - glide.from.y) * pace }
      stop()
      ride = wire
      glide = { from: here, to: target }
      progress.jump(0)
      const velocity = setOff(speed, here, target)
      running = animate(progress, 1, transition ? { ...transition, velocity: Math.min(3, velocity) } : cameraTween(here, target, area(), velocity))
    },
    takeFrom: (next) => {
      settle(cameraFor(next, area()))
      landing.set(next.zoom)
    },
    current: () => camera.get(),
  }
}
