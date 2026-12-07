import type { BrowserState } from './protocol.ts'
import type { WindowPart } from '@/integration/contract.ts'
import manifest from './integration.ts'
import { CanvasNavigation } from './window/CanvasNavigation.tsx'

/** The browser's part of the window: mounts native Canvas navigation whenever a conversation's page canvas is visible. */
const part: WindowPart<BrowserState> = {
  manifest,
  unknown: {},
  sample: () => ({}),
  canvasNavigation: CanvasNavigation,
  mark: { symbol: 'Br', hue: 248 },
}

export default part
