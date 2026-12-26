import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compositorSprings, onCompositor } from '../src/lib/compositor-springs.ts'

const SPRING = 'linear(0, 0.25, 0.75, 1)'
const settings = (easing: string) => ({ delay: 20, duration: 420, easing, fill: 'both' as const, iterations: 1 })

test('a spring between two places becomes keyframes on a straight line, through the same points', () => {
  const spring = onCompositor({ transform: ['translateX(100%) translateY(0px) scale(1)', 'translateX(0%) translateY(-40px) scale(0.5)'] }, settings(SPRING))
  assert.deepEqual(spring, [
    { transform: [
      'translateX(100%) translateY(0px) scale(1)',
      'translateX(75%) translateY(-10px) scale(0.875)',
      'translateX(25%) translateY(-30px) scale(0.625)',
      'translateX(0%) translateY(-40px) scale(0.5)',
    ] },
    settings('linear'),
  ])
  assert.deepEqual(onCompositor({ opacity: [0, 1] }, settings(SPRING))?.[0], { opacity: ['0', '0.25', '0.75', '1'] })
  assert.deepEqual(onCompositor({ opacity: ['0.2', '1'] }, settings(SPRING))?.[0], { opacity: ['0.2', '0.4', '0.8', '1'] })
})

test('a spring that overshoots keeps going past its end and back', () => {
  const [keyframes] = onCompositor({ transform: ['translateX(0px)', 'translateX(10px)'] }, settings('linear(0, 1.2, 0.98, 1)'))!
  assert.deepEqual(keyframes, { transform: ['translateX(0px)', 'translateX(12px)', 'translateX(9.8px)', 'translateX(10px)'] })
})

test('what is not a spring between two such values is left as it came', () => {
  const slide = ['translateX(0px)', 'translateX(10px)']
  for (const [why, keyframes, options] of [
    ['a plain curve is on the compositor already', { transform: slide }, settings('cubic-bezier(0.22, 1, 0.36, 1)')],
    ['a straight line too', { transform: slide }, settings('linear')],
    ['points with places of their own', { transform: slide }, settings('linear(0, 0.4 80%, 1)')],
    ['more than a start and an end', { transform: [...slide, 'translateX(0px)'] }, settings(SPRING)],
    ['keyframes with places of their own', { transform: slide, offset: [0, 1] }, settings(SPRING)],
    ['two values at once', { transform: slide, opacity: [0, 1] }, settings(SPRING)],
    ['a value the compositor does not move', { height: ['0px', '10px'] }, settings(SPRING)],
    ['ways that do not match', { transform: ['none', 'translateX(10px)'] }, settings(SPRING)],
    ['a share of its size against a length', { transform: ['translateX(0%)', 'translateX(10px)'] }, settings(SPRING)],
    ['sums it would have to work out', { transform: ['translateX(calc(1px + 2%))', 'translateX(calc(3px + 4%))'] }, settings(SPRING)],
    ['a matrix, which turns as it goes', { transform: ['matrix(1, 0, 0, 1, 0, 0)', 'matrix(0, 1, -1, 0, 0, 0)'] }, settings(SPRING)],
    ['nothing that moves', { transform: [slide[0], slide[0]] }, settings(SPRING)],
    ['a list of whole keyframes', [{ transform: slide[0] }, { transform: slide[1] }], settings(SPRING)],
    ['only a duration', { transform: slide }, 300],
    ['nothing at all', null, undefined],
  ] as const) assert.equal(onCompositor(keyframes as never, options as never), null, why)
})

test('every animation goes through once, however often the window loads this again', () => {
  const played: unknown[][] = []
  class Part {
    animate(...args: unknown[]) {
      played.push([this, ...args])
      return 'playing'
    }
  }
  const own = Part.prototype.animate
  const undo = compositorSprings(Part.prototype as never)
  const undoSecond = compositorSprings(Part.prototype as never)
  const part = new Part()

  assert.equal(part.animate({ opacity: [0, 1] }, settings(SPRING)), 'playing')
  assert.equal(part.animate({ opacity: [0, 1] }, 200), 'playing')
  assert.deepEqual(played, [
    [part, { opacity: ['0', '0.25', '0.75', '1'] }, settings('linear')],
    [part, { opacity: [0, 1] }, 200],
  ])

  undoSecond()
  undo()
  assert.equal(Part.prototype.animate, own)
})
