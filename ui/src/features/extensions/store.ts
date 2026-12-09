import { create } from 'zustand'
import type { ExtensionEntry, ExtensionsState } from '#shared/pi-resources/wire.ts'
import { hostStore, runCommand, useHasHost } from '@/lib/host/index.ts'
import { SAMPLE_EXTENSIONS } from './sample-data.ts'

/**
 * The Pi extensions page's state (039-skills-and-extensions): what the host last read from Pi, and the sample for a
 * window with no host. The host answers each command with Pi's packages and extensions as they stand.
 */
interface ExtensionsStore {
  /** What the host last read from Pi. Null until it answers. */
  live: ExtensionsState | null
  /** The sample. A switch changes only this. */
  sample: ExtensionsState
  /** The extensions being turned off or on now, by path. */
  turning: readonly string[]
  /** This window asked Pi to check for updates and waits for the answer. */
  checking: boolean
}

export const useExtensions = create<ExtensionsStore>()(() => ({ live: null, sample: SAMPLE_EXTENSIONS, turning: [], checking: false }))

/** What the page can do. Each rejects with the reason it did not happen, in words the page shows. */
export interface ExtensionActions {
  refresh(): Promise<void>
  checkUpdates(): Promise<void>
  turn(path: string, on: boolean, expected?: {from: ExtensionEntry['from']; package: string | null; on: boolean; version: string | null}): Promise<void>
}

async function turning(path: string, work: () => Promise<void>): Promise<void> {
  useExtensions.setState(({ turning: now }) => ({ turning: [...now, path] }))
  try {
    await work()
  } finally {
    useExtensions.setState(({ turning: now }) => ({ turning: now.filter((one) => one !== path) }))
  }
}

/** Every answer is the host's whole reading as it stands then, with what Pi's last check found, so the latest is kept. */
const keep = async (read: () => Promise<ExtensionsState>) => {
  const owner = hostStore.getState()
  const state = await read()
  const now = hostStore.getState()
  if (now.home !== owner.home || now.epoch !== owner.epoch) throw Error('The Pi settings owner changed.')
  useExtensions.setState({ live: state })
}
hostStore.subscribe((now, before) => {
  if (now.home !== before.home || now.epoch !== before.epoch) useExtensions.setState({ live: null, turning: [], checking: false })
})

const hostActions: ExtensionActions = {
  refresh: () => keep(() => runCommand('extensions.refresh')),
  checkUpdates: async () => {
    useExtensions.setState({ checking: true })
    try {
      await keep(() => runCommand('extensions.check-updates'))
    } finally {
      useExtensions.setState({ checking: false })
    }
  },
  turn: (path, on, expected) => turning(path, () => keep(() => on ? runCommand('extensions.turn-on', { path, expected }) : runCommand('extensions.turn-off', { path, expected }))),
}

const flip = (entries: ExtensionEntry[], path: string, on: boolean) => entries.map((entry) => (entry.path === path ? { ...entry, on } : entry))

const sampleActions: ExtensionActions = {
  refresh: async () => {},
  checkUpdates: async () => {
    useExtensions.setState(({ sample }) => ({ sample: { ...sample, updates: { checking: false, checkedAt: new Date().toISOString() } } }))
  },
  turn: async (path, on) => {
    useExtensions.setState(({ sample }) => ({
      sample: {
        ...sample,
        packages: sample.packages.map((pkg) => ({ ...pkg, extensions: flip(pkg.extensions, path, on) })),
        own: flip(sample.own, path, on),
        builtIn: flip(sample.builtIn, path, on),
      },
    }))
  },
}

export const extensionActions = (live: boolean): ExtensionActions => (live ? hostActions : sampleActions)

/** What the page draws: with a host, only what it read from Pi, and null until it answers. Without one, the sample. */
export function useShownExtensions(): { live: boolean; state: ExtensionsState | null } {
  const live = useHasHost()
  const fromHost = useExtensions((store) => store.live)
  const sample = useExtensions((store) => store.sample)
  return { live, state: live ? fromHost : sample }
}
