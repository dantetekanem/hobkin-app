import { useLayoutEffect } from 'react'

/**
 * Puts the keyboard in a field each time it is asked for, counted by `asked`, the ask that mounted the component too.
 * `handled` counts the asks already answered, kept by whoever outlives the field. A part drawn only while it is out, as
 * the outline's body is, is mounted by the very press that brings it out: remembering whether it was out before, it
 * would never take the keyboard, and the letters typed next would reach the review's keys (A opens Submit on Approve).
 * It is mounted again later by the pointer, with no new ask: counting asks of its own, it would take the keyboard then.
 */
export function useAskedFocus(asked: number, field: () => { focus(options?: FocusOptions): void } | null, handled: { current: number }): void {
  useLayoutEffect(() => {
    if (asked <= handled.current) return
    handled.current = asked
    field()?.focus({ preventScroll: true })
  })
}
