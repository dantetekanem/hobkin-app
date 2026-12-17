import type { BrowserState } from './protocol.ts'
import type { WindowPart } from '@/integration/contract.ts'
import manifest from './integration.ts'
import { BackgroundNavigation } from './window/BackgroundNavigation.tsx'
import { CanvasNavigation } from './window/CanvasNavigation.tsx'

/** The browser's part of the window: drives visible Canvas panes, background Canvas fallbacks, and isolated routine browsers. */
const part: WindowPart<BrowserState> = {
  manifest,
  unknown: {},
  sample: () => ({}),
  canvasNavigation: CanvasNavigation,
  background: BackgroundNavigation,
  mark: { symbol: 'Br', hue: 248 },
}

export default part
