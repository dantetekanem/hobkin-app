import { useCallback, useEffect, useLayoutEffect, useRef, type FocusEvent, type KeyboardEvent, type RefObject } from 'react'

/** Keep focus at the nearest surviving stop when a row leaves either queue. */
export function useRowFocus(main: RefObject<HTMLDivElement | null>, rows: unknown, covered = false) {
  const keyboard = useRef({ held: false, at: 0 })
  const stops = () => [...(main.current?.querySelectorAll<HTMLElement>('[data-stop]') ?? [])]
  const onFocus = (event: FocusEvent<HTMLDivElement>) => {
    if (!main.current?.contains(event.target)) return
    keyboard.current.held = true
    const at = stops().findIndex((stop) => stop === event.target || stop.contains(event.target))
    if (at >= 0) keyboard.current.at = at
  }
  const onBlur = (event: FocusEvent<HTMLDivElement>) => {
    if (event.relatedTarget instanceof Node && !event.currentTarget.contains(event.relatedTarget)) keyboard.current.held = false
  }
  const keepKeyboard = () => {
    requestAnimationFrame(() => {
      if (covered) return
      const active = document.activeElement
      if (!keyboard.current.held || (active && active !== document.body)) return
      const all = stops()
      all[Math.min(keyboard.current.at, all.length - 1)]?.focus({ preventScroll: true })
    })
  }
  useEffect(keepKeyboard, [rows])
  // The finished cards hold one function, which keeps the keyboard as this screen's latest draw knows to.
  const latestKeepKeyboard = useRef(keepKeyboard)
  useLayoutEffect(() => {
    latestKeepKeyboard.current = keepKeyboard
  })
  const rowsLeft = useCallback(() => latestKeepKeyboard.current(), [])

  return { onFocus, onBlur, rowsLeft }
}

export function rowKey(event: KeyboardEvent<HTMLDivElement>) {
  const target = event.target
  if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || !(target instanceof HTMLElement)) return
  if (target.matches('input, textarea, [contenteditable="true"]')) return
  // Enter presses whatever has the keyboard, taken here rather than left to the browser. A key held down presses it
  // once: its repeats never give a second click, such as the one that confirms Close without merging.
  if (event.key === 'Enter' && target.matches('button, a[href]')) {
    event.preventDefault()
    if (!event.repeat) target.click()
    return
  }
  const item = target.closest<HTMLElement>('[data-work-item]')
  if (!item) return
  const main = item.matches('[data-work-main]') ? item : item.querySelector<HTMLElement>('[data-work-main]')
  const controls = controlsOf(item)
  const at = controls.indexOf(target)

  // Left and Right move along the row: from the row to its own choices and back. The walk stops at both ends.
  if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
    const next = Math.max(-1, Math.min(controls.length - 1, at + (event.key === 'ArrowRight' ? 1 : -1)))
    if (next !== at) (next === -1 ? main : controls[next])?.focus()
    event.preventDefault()
    return
  }
  if (at === -1) return
  if (event.key === 'Escape') {
    // One step back, onto the row.
    main?.focus()
    event.preventDefault()
  } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
    // The walk between rows goes on from the row this choice belongs to.
    main?.focus()
  }
}

/** A row's own choices that can be pressed now, in reading order. A row inside a row keeps its choices to itself. */
function controlsOf(item: HTMLElement): HTMLElement[] {
  const all = [...item.querySelectorAll<HTMLElement>('[data-row-control]')]
  return all.filter((control) => {
    const ownRow = control.closest('[data-work-item]') === item
    const pressable = !control.matches(':disabled, [aria-disabled="true"]')
    return ownRow && pressable
  })
}
