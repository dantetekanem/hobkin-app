import { choiceForOffer, offerKey, type EngineChoice, type EngineOffer } from './rules.ts'

/**
 * Where the New hobkin sheet's keyboard goes (`NewHobkin.tsx`). Command+N and Enter start a hobkin, so the keyboard belongs
 * on Start. If the selected destination is unavailable, a disabled Start button cannot take the
 * keyboard: it would stay on the page behind the sheet, where Enter sends that page's message.
 */

type TabPress = Pick<KeyboardEvent, 'key' | 'shiftKey' | 'ctrlKey' | 'metaKey' | 'altKey'>

/**
 * What Tab or Shift+Tab on Start chooses next: the next (or previous) available model or mode in the sheet,
 * wrapping across tiers, installed apps, Custom, and Autoresearch. Null for any other key or an empty list.
 */
export function choiceOnTab(
  press: TabPress,
  choice: EngineChoice,
  offers: readonly EngineOffer[],
  rememberedPi?: Extract<EngineChoice, { kind: 'pi' }> | null,
): EngineChoice | null {
  if (press.key !== 'Tab' || press.ctrlKey || press.metaKey || press.altKey || offers.length === 0) return null
  const current = offers.findIndex((offer) => offerKey(offer) === offerKey(choice))
  const nextIndex = current < 0
    ? (press.shiftKey ? offers.length - 1 : 0)
    : (current + (press.shiftKey ? -1 : 1) + offers.length) % offers.length
  return choiceForOffer(offers[nextIndex]!, choice, rememberedPi)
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
