import { UsersRound } from 'lucide-react'
import { lazyScreen } from '@/app/lazy-screen.ts'
import type { WindowPart } from '@/integration/contract.ts'
import manifest from './integration.ts'
import { ConferenceSettingsPanel } from './window/SettingsPanel.tsx'

// Only activity revisions travel in the public slice. Read the room when the screen opens.
const part: WindowPart<{ agentActivity: Record<string, string> }> = {
  manifest,
  unknown: { agentActivity: {} },
  sample: () => ({ agentActivity: {} }),
  screens: [{ id: manifest.screens[0].id, icon: UsersRound, component: lazyScreen(() => import('./window/ConferenceRoom.tsx')) }],
  settings: ConferenceSettingsPanel,
  mark: { symbol: 'Cr', hue: 45 },
}

export default part
