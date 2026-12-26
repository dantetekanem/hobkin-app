import assert from 'node:assert/strict'
import { test } from 'node:test'
import { CLOSED, RESTARTS, STARTING_LOOKS, UNANSWERED, sceneNext, type SceneEffect, type SceneEvent, type SceneLife } from '../src/app/theme-scene-life.ts'

type Told = SceneEvent | SceneEvent['type']

/** Lives through events in order, and answers where it ended and everything the window did. */
function live(events: readonly Told[], from: SceneLife = CLOSED): { life: SceneLife; done: SceneEffect[] } {
  let life = from
  const done: SceneEffect[] = []
  for (const event of events) {
    const [next, effects] = sceneNext(life, typeof event === 'string' ? ({ type: event } as SceneEvent) : event)
    life = next
    done.push(...effects)
  }
  return { life, done }
}
const drawing = live(['open', 'ready', 'picture']).life
const times = (count: number, event: Told): Told[] => Array.from({ length: count }, () => event)

test('a scene opens a page, gives it the code, and shows once it has drawn a picture', () => {
  const { life, done } = live(['open', 'ready', 'picture'])

  assert.deepEqual(done, ['add page', 'start', 'show', 'report'])
  assert.deepEqual([life.phase, life.missed], ['running', 0])
})

test('code that hangs is asked, and after two questions without an answer its page is taken away', () => {
  const answering = live([...times(20, 'look').flatMap((look): Told[] => [look, 'answer'])], drawing)
  const hanging = live(times(UNANSWERED + 1, 'look'), drawing)

  assert.equal(answering.life.phase, 'running')
  assert.deepEqual(hanging.done, [...times(UNANSWERED, 'look').map(() => 'ask' as const), 'remove page', 'report'])
  assert.equal(hanging.life.phase, 'stopped')
  assert.match(hanging.life.why!, /stopped answering/)
  assert.equal(live(['picture', 'answer', 'ready', 'look'], hanging.life).life, hanging.life, 'what a gone page said late changes nothing')
})

test('a scene nobody sees holds, and is never stopped for its silence', () => {
  const held = live([{ type: 'moving', moving: false }, ...times(50, 'look')], drawing)
  const back = live([{ type: 'moving', moving: true }], held.life)

  assert.deepEqual([held.life.phase, held.done], ['running', ['hold']])
  assert.deepEqual([back.life.phase, back.life.missed, back.done], ['running', 0, ['move']])
  assert.deepEqual(live([{ type: 'moving', moving: false }, 'open', 'ready', 'picture']).done, ['add page', 'start', 'show', 'report'], 'one hidden from the start still draws its picture')
})

test('a page that never draws is given up on, and one that never opened is tried again when the host is back', () => {
  const silent = live(['open', 'ready', ...times(STARTING_LOOKS + 1, 'look')])
  const closed = live(['open', ...times(STARTING_LOOKS + 1, 'look')])

  assert.deepEqual([silent.life.phase, silent.life.why], ['stopped', 'It drew nothing in 12 seconds.'])
  assert.deepEqual([closed.life.phase, closed.life.unreachable], ['stopped', true])
  assert.deepEqual(live(['host'], silent.life).done, [], 'code that failed is not run again and again')
  assert.deepEqual([live(['host'], closed.life).life.phase, live(['host'], closed.life).done], ['opening', ['add page']])
})

test('a scene the graphics dropped starts again, a few times only', () => {
  const again: Told[] = ['lost', 'ready', 'picture']
  const restarted = live(again, drawing)
  const given = live([...times(RESTARTS, 'lost').flatMap(() => again), 'lost'], drawing)

  assert.deepEqual(restarted.done, ['remove page', 'add page', 'start', 'show', 'report'])
  assert.deepEqual([given.life.phase, given.life.restarts], ['stopped', RESTARTS])
  assert.equal(given.done.filter((effect) => effect === 'add page').length, RESTARTS)
})

test('an error in the code is said in its words, and closing takes the page away', () => {
  const failed = live([{ type: 'failed', words: 'TypeError: x is not a function (line 3)' }], drawing)
  const closed = live(['close'], drawing)

  assert.deepEqual([failed.life.why, failed.done], ['TypeError: x is not a function (line 3)', ['remove page', 'report']])
  assert.deepEqual([closed.life.phase, closed.done], ['closed', ['remove page']])
  assert.deepEqual(live(['close'], failed.life).done, [], 'there is no page left to take away')
  assert.deepEqual(live(['open'], failed.life).life.phase, 'opening', 'another theme may open one again')
})
