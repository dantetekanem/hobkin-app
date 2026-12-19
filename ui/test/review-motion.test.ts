import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement, useState } from 'react'
import { useGraphCut, useReviewSlide } from '../src/features/review/useReviewSlide.ts'
import { createReviewMemory } from '../src/features/review/state/memory.ts'
import { createSession } from '../src/features/review/state/session.ts'
import { largeReview } from '../src/features/review/sample/large.ts'
import { createCameraRig, type Animate } from '../src/features/review/story/rig.ts'
import { mountCounting } from './render-count.ts'

/** Read the playback curve the real camera gives Motion, without a wall clock or simulated frame loop. */
function cameraTimeline() {
  const moves: Parameters<Animate>[2][] = []
  const rig = createCameraRig({ animate: (_value, _target, transition) => {
    moves.push(transition)
    return { stop() {} }
  } })
  rig.setCanvas({ width: 1200, height: 800 }, { top: 100, bottom: 100 })
  const travel = (x: number, y = 0, zoom = 1) => {
    rig.goTo({ x, y, zoom })
    const config = moves.at(-1)!
    const duration = config.duration!
    const at = (fraction: number) => {
      assert.ok('ease' in config && typeof config.ease === 'function')
      return config.ease(fraction)
    }
    return { duration, at }
  }
  return { rig, travel }
}

test('the camera gives distant nodes more time, easing through the whole trip in either direction', () => {
  const { rig, travel } = cameraTimeline()
  const near = travel(150)
  const across = travel(1200)
  const far = travel(3150)
  const diagonal = travel(-2520, -945)
  assert.ok(near.duration < across.duration && across.duration < far.duration)
  assert.ok(Math.abs(far.duration - diagonal.duration) < 1e-9, 'same span of the viewport in either direction')
  assert.equal(travel(0, 600).duration, across.duration)
  assert.ok(travel(120000).duration <= 1.1, 'a huge graph never locks the reader into a long flight')
  for (const move of [near, across, far, diagonal]) {
    const path = Array.from({ length: 101 }, (_, i) => move.at(i / 100))
    assert.equal(path[0], 0)
    assert.equal(path.at(-1), 1)
    assert.ok(path.every((p, i) => i === 0 || p > path[i - 1]!))
    assert.ok(path[10]! < 0.05 && path[90]! > 0.95)
    assert.ok(Math.abs(path[50]! - 0.5) < 0.01, 'half the distance takes half the time')
    assert.ok(move.at(0.08 / move.duration) < 0.1, 'a slow opening frame must not consume most of the move')
  }
  rig.goTo({ x: 0, y: 0, zoom: 0.5 }, { cut: true })
  assert.equal(travel(2400, 0, 0.5).duration, across.duration, 'use visible distance, not world coordinates')
})

test('a second target keeps forward momentum but a reversal leaves the current frame gently', () => {
  const { rig, travel } = cameraTimeline()
  travel(3000)
  rig.progress.setWithVelocity(0.38, 0.4, 20)
  const forward = travel(4200)
  assert.equal(rig.current().x, 1200)
  assert.ok(Math.abs(forward.at(0.001) / (0.001 * forward.duration) - 1) < 0.01)
  rig.progress.setWithVelocity(0.2, 0.3, 20)
  const back = travel(0)
  assert.equal(rig.current().x, 2100)
  assert.ok(back.at(0.01) < 0.001, 'no kick in the opposite direction')
  rig.progress.setWithVelocity(0.25, 0.5, 20)
  const close = travel(1040)
  for (let i = 1; i <= 100; i++) {
    assert.ok(close.at(i / 100) >= close.at((i - 1) / 100) && close.at(i / 100) <= 1)
  }
  rig.progress.set(close.at(1))
  assert.equal(rig.current().x, 1040)
})

test('a growing canvas retargets the live glide without a snap, another spring or losing its reversal', () => {
  let starts = 0
  let stops = 0
  const rig = createCameraRig({ animate: () => {
    starts++
    return { stop: () => { stops++ } }
  } })
  const home = { x: 0, y: 0, zoom: 1 }
  rig.goTo(home, { cut: true })
  rig.goTo({ x: 100, y: 20, zoom: 1 })
  rig.progress.set(0.4)
  for (let i = 1; i <= 6; i++) {
    rig.goTo({ x: 100 + i, y: 20, zoom: 1 }, { resizing: true })
    assert.equal(rig.current().x, 40, 'resizing does not teleport to the destination')
  }
  assert.deepEqual([starts, stops], [1, 0])
  rig.progress.set(0.5)
  assert.equal(rig.current().x, 53, 'the same glide now reaches the adjusted destination')
  rig.goTo(home)
  assert.equal(rig.current().x, 53)
  assert.deepEqual([starts, stops], [2, 1])
  rig.progress.set(1)
  assert.equal(rig.current().x, 0)
  rig.goTo({ x: 5, y: 0, zoom: 1 }, { resizing: true })
  assert.equal(rig.current().x, 5, 'an idle camera tracks the canvas directly')
  assert.equal(starts, 2)
})

test('fifty rapid moves never redraw the stage just to start an animation; Still only fades', async () => {
  const session = createSession(largeReview().review, createReviewMemory())
  const plays: Keyframe[][] = []
  let cancellations = 0
  const graph = { current: { animate(frames: Keyframe[]) {
    plays.push(frames)
    return { cancel: () => { cancellations++ } }
  } } }
  let reduce: (still: boolean) => void
  function Stage() {
    const [still, set] = useState(false)
    reduce = set
    useGraphCut(graph, session, still)
    return null
  }
  const react = await mountCounting(() => createElement(Stage))
  for (let i = 0; i < 50; i++) await react.change(() => session.getState().goTo(i % 2 ? 0 : 1))
  assert.equal(react.commits, 1)
  assert.equal(plays.length, 0)
  await react.change(() => reduce(true))
  assert.equal(plays.length, 0, 'changing the setting never replays a previous move')
  for (const step of [1, 0]) await react.change(() => session.getState().goTo(step))
  assert.equal(plays.length, 2)
  assert.equal(cancellations, 1)
  assert.ok(plays.flat().every(frame => Object.keys(frame).join() === 'opacity'))
  assert.equal(react.commits, 2)
  await react.unmount()
  assert.equal(cancellations, 2)
  session.getState().goTo(1)
  assert.equal(plays.length, 2)
})

async function reader() {
  const plays: { frames: Keyframe[]; cancelled: boolean; progress: number | null }[] = []
  const page = {
    current: {
      animate(frames: Keyframe[]) {
        const play = { frames, cancelled: false, progress: null as number | null }
        plays.push(play)
        return { effect: { getComputedTiming: () => ({ progress: play.progress }) }, cancel: () => { play.cancelled = true } }
      },
    },
  }
  type Place = { id: string | null; at: number; still?: boolean }
  let show: (place: Place) => void
  function Read() {
    const [place, set] = useState<Place>({ id: 'brief', at: 0 })
    show = set
    useReviewSlide(page, place.id, place.at, !!place.still)
    return null
  }
  const react = await mountCounting(() => createElement(Read))
  return { plays, react, go: (place: Place) => react.change(() => show(place)) }
}

test('reader navigation reverses, retargets on the same commit and never queues the old page', async () => {
  const { plays, react, go } = await reader()
  assert.equal(plays.length, 0)
  await go({ id: 'next', at: 1 })
  await go({ id: 'brief', at: 0 })
  assert.equal(plays.length, 2)
  const [forward, backward] = plays
  assert.ok(forward && backward)
  assert.equal(forward.cancelled, true)
  assert.equal(backward.cancelled, false)
  assert.ok(parseFloat(String(forward.frames[0]?.translate)) > 0)
  assert.ok(parseFloat(String(backward.frames[0]?.translate)) < 0)
  assert.deepEqual(forward.frames.at(-1), backward.frames.at(-1))
  await go({ id: 'brief', at: 0 })
  assert.equal(plays.length, 2, 'the same place does not replay on a new status')
  assert.equal(react.commits, 4, 'motion adds no React commits')
  await react.unmount()
  assert.ok(backward.cancelled)
})

test('a rapid reversal starts at the actual visible offset and opacity, without a second flash', async () => {
  const { plays, react, go } = await reader()
  await go({ id: 'next', at: 1 })
  plays[0]!.progress = 0.75
  const first = plays[0]!.frames[0]!
  await go({ id: 'brief', at: 0 })
  const continued = plays[1]!.frames[0]!
  assert.equal(parseFloat(String(continued.translate)), parseFloat(String(first.translate)) / 4)
  assert.equal(continued.opacity, 1 - (1 - Number(first.opacity)) / 4)
  plays[1]!.progress = 0.5
  await go({ id: 'next', at: 1 })
  assert.equal(parseFloat(String(plays[2]!.frames[0]?.translate)), parseFloat(String(first.translate)) / 8)
  await react.unmount()
})

test('a change in place is distinct from travel; closing and Still cancel rather than replay', async () => {
  const { plays, react, go } = await reader()
  await go({ id: 'evidence', at: 0 })
  assert.equal(plays.length, 1)
  assert.equal(parseFloat(String(plays[0]?.frames[0]?.translate)), 0)
  await go({ id: null, at: 0 })
  assert.ok(plays[0]?.cancelled)
  await go({ id: 'step', at: 3, still: true })
  await go({ id: 'step', at: 3 })
  assert.equal(plays.length, 1)
  await go({ id: 'second', at: 2 })
  await go({ id: 'second', at: 2, still: true })
  assert.equal(plays.length, 2)
  assert.ok(plays[1]?.cancelled)
  await react.unmount()
})
