/**
 * The camera over the graph, for one open review: the rig of motion values (`rig.ts`), written to React Flow's viewport,
 * so every camera move is one transform on one element.
 *
 * Purpose of the motion: explanation and spatial consistency. A step change is seen occasionally and is the point of
 * the story, so it travels (spring.travel, about 650ms), straight from where the camera is to where it lands. A second
 * key press mid-flight glides from where the camera is, with the speed it has.
 */
import { useMotionValueEvent } from 'motion/react'
import { useState } from 'react'
import { useReactFlow } from '@xyflow/react'
import type { Viewport } from './camera.ts'
import { createCameraRig, type CameraRig } from './rig.ts'

export type { CameraRig, Ride } from './rig.ts'

const close = (a: number, b: number, by = 0.01) => Math.abs(a - b) < by

/**
 * How far right of the canvas's middle the middle of what the steps panel, the outline and the proof leave uncovered
 * is, as they are on screen. What floats over the graph centers on it.
 */
export function uncoveredMiddle(rig: Pick<CameraRig, 'side' | 'outline' | 'proof'>): number {
  return (rig.side.get() + rig.outline.get() - rig.proof.get()) / 2
}

/** When the viewport first becomes writable, the rig can already be
 * at the chosen definition. Use its current shot, never a stale mount-time destination. */
export function alignViewport(flow: { getViewport(): Viewport; setViewport(next: Viewport): unknown }, next: Viewport) {
  const now = flow.getViewport()
  if (close(now.x, next.x) && close(now.y, next.y) && close(now.zoom, next.zoom, 0.0005)) return
  void flow.setViewport(next)
}

export function useCamera(): CameraRig {
  const flow = useReactFlow()
  const [rig] = useState(() => createCameraRig())

  useMotionValueEvent(rig.viewport, 'change', (next) => alignViewport(flow, next))

  return rig
}
