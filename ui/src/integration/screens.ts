import { Puzzle, type LucideIcon } from 'lucide-react'
import { createElement, type ComponentType } from 'react'
import { hostStore } from '../lib/host/client.ts'
import type { ReviewedScreen } from '#shared/protocol/messages.ts'
import { windowParts } from './registry.ts'

/** A screen an integration's part draws, with what its manifest says of it. */
export interface PartScreen {
  /** The integration the screen belongs to. */
  integration: string
  id: string
  label: string
  line: string
  keywords: readonly string[]
  icon: LucideIcon
  component: ComponentType
}

let held: { parts: ReturnType<typeof windowParts>; reviewed?: readonly ReviewedScreen[]; screens: readonly PartScreen[] } | null = null

/** Every screen of every part, in the order of their folders and of their manifests. A screen with no drawing is left out. */
export function partScreens(): readonly PartScreen[] {
  const parts = windowParts()
  const reviewed = hostStore.getState().reviewedScreens
  if (held?.parts === parts && held.reviewed === reviewed) return held.screens
  const screens = parts.flatMap((part) =>
    (part.screens ?? []).flatMap((drawn): PartScreen[] => {
      const named = part.manifest.screens.find(({ id }) => id === drawn.id)
      return named ? [{ integration: part.manifest.id, ...named, icon: drawn.icon, component: drawn.component }] : []
    }),
  )
  for (const screen of reviewed ?? []) {
    if (!/^http:\/\/127\.0\.0\.1:\d+\/reviewed-window\/[a-f0-9]{64}#/.test(screen.url) || screens.some(other => other.id === screen.id)) continue
    screens.push({ ...screen, icon: Puzzle, component: () => createElement('iframe', {
      title: screen.label, src: screen.url, sandbox: 'allow-scripts', referrerPolicy: 'no-referrer',
      className: 'h-full w-full border-0 pt-24',
    }) })
  }
  held = { parts, reviewed, screens }
  return screens
}

export function partScreen(id: string): PartScreen | undefined {
  return partScreens().find((screen) => screen.id === id)
}

/** Whether a screen belongs to an integration's part: the screens the menu lists after Work, which the user can take out. */
export const isPartScreen = (id: string): boolean => partScreen(id) !== undefined
