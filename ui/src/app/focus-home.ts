import { focusInput, requestCanvasFocus } from './focus.ts'
import { keyboardHomeFor } from './key-map.ts'
import { useView } from './view-store.ts'

/**
 * Hands the keyboard home when something drawn over the window lets it go: the file viewer, a question, the tiers,
 * the spotlight. Return to the agent the user was reading when one is open.
 */
export function focusHome(): void {
  if (keyboardHomeFor(useView.getState().screen) === 'canvas') requestCanvasFocus()
  else focusInput()
}
