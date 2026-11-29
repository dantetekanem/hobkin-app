import { TIER_IDS, type TierId } from '#shared/tiers/tiers.ts'
import type { EngineChoice } from './rules.ts'

/**
 * Where the New hobkin sheet's keyboard goes (`NewHobkin.tsx`). Command+N and Enter start a hobkin, so the keyboard belongs
 * on Start. Start waits, disabled, until the sheet has read the model settings, and a disabled button cannot take the
 * keyboard: it would stay on the page behind the sheet, where Enter sends that page's message.
 */

type TabPress = Pick<KeyboardEvent, 'key' | 'shiftKey' | 'ctrlKey' | 'metaKey' | 'altKey'>

export function tierOnTab(press: TabPress, current: TierId | null): TierId | null {
  if (press.key !== 'Tab' || press.ctrlKey || press.metaKey || press.altKey) return null
  if (current === null) return press.shiftKey ? TIER_IDS[TIER_IDS.length - 1]! : TIER_IDS[0]
  const step = press.shiftKey ? -1 : 1
  return TIER_IDS[(TIER_IDS.indexOf(current) + step + TIER_IDS.length) % TIER_IDS.length]!
}

/**
 * What Tab or Shift+Tab on Start chooses next: Autoresearch on the next tier, so it stays chosen, and the next plain tier
 * for anything else. Null for any other key.
 */
export function choiceOnTab(press: TabPress, choice: EngineChoice): EngineChoice | null {
  if (choice.kind === 'autoresearch') {
    const tier = tierOnTab(press, choice.tier)
    return tier ? { kind: 'autoresearch', tier } : null
  }
  const tier = tierOnTab(press, choice.kind === 'tier' ? choice.tier : null)
  return tier ? { kind: 'tier', tier } : null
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
