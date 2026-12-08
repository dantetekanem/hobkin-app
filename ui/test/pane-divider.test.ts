import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ResizeHandle } from '../src/app/Divider.tsx'

function press(button: number, isPrimary: boolean) {
  const down = new Event('pointerdown', { cancelable: true })
  let selected = true
  let focused = false
  let captured: number | null = null
  let started = false
  const handle = {
    ownerDocument: { getSelection: () => ({ removeAllRanges: () => { selected = false } }) },
    focus: () => { focused = true },
    setPointerCapture: (id: number) => { captured = id },
  }
  const resize = ResizeHandle({ onPointerDown: () => { started = true } })
  resize.props.onPointerDown({
    button, isPrimary, pointerId: 7, currentTarget: handle,
    preventDefault: () => down.preventDefault(), stopPropagation: () => down.stopPropagation(),
  })
  return { blockedTextDrag: down.defaultPrevented, selected, focused, captured, started }
}

test('pressing a divider claims the drag and clears the selection before the Comment/Copy toolbar can reopen', () => {
  assert.deepEqual(press(0, true), { blockedTextDrag: true, selected: false, focused: true, captured: 7, started: true })
})

test('a right click or a secondary touch does not resize or disturb the selection', () => {
  const unchanged = { blockedTextDrag: false, selected: true, focused: false, captured: null, started: false }
  assert.deepEqual(press(2, true), unchanged)
  assert.deepEqual(press(0, false), unchanged)
})

test('only the captured pointer resizes; losing capture releases the selection lock', () => {
  const calls: string[] = []
  const { props } = ResizeHandle({
    onPointerMove: () => calls.push('move'), onPointerUp: () => calls.push('finish'),
    onLostPointerCapture: () => calls.push('release'),
  })
  const handle = { dataset: {} as DOMStringMap, hasPointerCapture: (id: number) => id === 7 }
  const captured = { pointerId: 7, currentTarget: handle }
  const other = { pointerId: 8, currentTarget: handle }
  props.onGotPointerCapture(captured)
  assert.equal(handle.dataset.resizing, '')
  props.onPointerMove(other)
  props.onPointerUp(other)
  props.onPointerMove(captured)
  props.onPointerUp(captured)
  props.onLostPointerCapture(captured)
  assert.equal(handle.dataset.resizing, undefined)
  assert.deepEqual(calls, ['move', 'finish', 'release'])
})
