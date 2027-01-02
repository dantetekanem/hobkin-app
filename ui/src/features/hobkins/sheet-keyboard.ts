import type { KeyboardEvent as ReactKeyboardEvent } from 'react'
import type { EngineChoice } from './rules.ts'
import { choiceForSheetOffer, sheetKey, type SheetChoice, type SheetOffer } from '#shared/hobkins/specialists.ts'

/**
 * Where the New Hobkin sheet's keyboard goes (`NewHobkin.tsx`). Command+N and Enter start a Hobkin, so the keyboard belongs
 * on Start. If the selected destination is unavailable, a disabled Start button cannot take the
 * keyboard: it would stay on the page behind the sheet, where Enter sends that page's message.
 */

type TabPress = Pick<KeyboardEvent, 'key' | 'shiftKey' | 'ctrlKey' | 'metaKey' | 'altKey'>

/**
 * What Tab or Shift+Tab on Start chooses next: the next (or previous) available model or mode in the sheet,
 * wrapping across tiers or specialists, installed apps, Custom, and Autoresearch. Null for any other key or an empty list.
 */
export function choiceOnTab(
  press: TabPress,
  choice: SheetChoice,
  offers: readonly SheetOffer[],
  rememberedPi?: Extract<EngineChoice, { kind: 'pi' }> | null,
): SheetChoice | null {
  if (press.key !== 'Tab' || press.ctrlKey || press.metaKey || press.altKey || offers.length === 0) return null
  const current = offers.findIndex((offer) => sheetKey(offer) === sheetKey(choice))
  const nextIndex = current < 0
    ? (press.shiftKey ? offers.length - 1 : 0)
    : (current + (press.shiftKey ? -1 : 1) + offers.length) % offers.length
  return choiceForSheetOffer(offers[nextIndex]!, choice, rememberedPi)
}

/** Where the keyboard goes as the sheet opens: Start when it can be pressed, the sheet itself until then. */
export function openingFocus(start: HTMLButtonElement | null, popup: HTMLElement | null): HTMLElement | null {
  return start && !start.disabled ? start : popup
}

/**
 * Whether Start takes the keyboard once it can be pressed: when it is on the sheet itself or anywhere outside the form,
 * not when it is already in the form, on Start or on a control the user moved to.
 */
export function startTakesKeyboard(active: Element | null, form: Element | null): boolean {
  return !active || active === form || !form?.contains(active)
}

/** Which way an arrow key moves along a radio group: one on, one back, or not at all. */
function stepOf(key: string): number {
  if (key === 'ArrowDown' || key === 'ArrowRight') return 1
  if (key === 'ArrowUp' || key === 'ArrowLeft') return -1
  return 0
}

/** Arrow keys move along a radio group's buttons and choose, as Pi's own pickers do. */
export function moveIn(event: ReactKeyboardEvent<HTMLElement>, count: number, at: number, choose: (index: number) => void) {
  const delta = stepOf(event.key)
  if (!delta || event.metaKey || event.ctrlKey || event.altKey) return
  event.preventDefault()
  const group = event.currentTarget
  const next = Math.min(count - 1, Math.max(0, at + delta))
  if (next === at) return
  choose(next)
  requestAnimationFrame(() => group.querySelectorAll<HTMLElement>('[role="radio"]')[next]?.focus())
}
