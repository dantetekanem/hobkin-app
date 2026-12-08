import { Puzzle, type LucideIcon } from 'lucide-react'
import { createElement, useEffect, useRef, type ComponentType } from 'react'
import { appearanceAttributes, readScreenAppearance } from '#shared/integration/screen-appearance.ts'
import { hostStore } from '../lib/host/client.ts'
import type { ReviewedScreen } from '#shared/protocol/messages.ts'
import { integrationRunning, windowParts, type IntegrationCatalog } from './registry.ts'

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
  /** Only a host-reviewed iframe (not a bundled component) has this URL. */
  reviewedUrl?: string
}

/** The longest draft a reviewed screen may put in the composer. */
const ASK_LIMIT = 1000

/**
 * The words a reviewed screen asks to draft in the composer: only from its own iframe's window, only a
 * `{ type: 'hobkin:ask', text }` message, trimmed and capped. Anything else gives null.
 */
export function askFromFrame(event: Pick<MessageEvent, 'source' | 'data'>, own: MessageEventSource): string | null {
  if (event.source !== own) return null
  const data: unknown = event.data
  if (typeof data !== 'object' || data === null) return null
  const { type, text } = data as { type?: unknown; text?: unknown }
  if (type !== 'hobkin:ask' || typeof text !== 'string') return null
  const trimmed = text.trim().slice(0, ASK_LIMIT)
  return trimmed || null
}

function ReviewedFrame({ screen }: { screen: ReviewedScreen }) {
  const frame = useRef<HTMLIFrameElement>(null)
  // An opaque sandbox needs '*'. Send only display values, to this iframe. The one thing heard back is a draft for the
  // composer (`askFromFrame`), never a command.
  const showAppearance = () => frame.current?.contentWindow?.postMessage(readScreenAppearance(document.documentElement), '*')
  useEffect(() => {
    const observer = new MutationObserver(showAppearance)
    observer.observe(document.documentElement, { attributes: true, attributeFilter: appearanceAttributes })
    const listen = (event: MessageEvent) => {
      const own = frame.current?.contentWindow
      const text = own ? askFromFrame(event, own) : null
      // Dynamic, because Widgets reaches back to this module through the chat and view stores.
      if (text) void import('../features/home/Widgets.tsx').then(({ askHobkin }) => askHobkin(text))
    }
    window.addEventListener('message', listen)
    return () => {
      observer.disconnect()
      window.removeEventListener('message', listen)
    }
  }, [])
  return createElement('iframe', {
    ref: frame, onLoad: showAppearance, title: screen.label, src: screen.url, sandbox: 'allow-scripts',
    'data-ui-drive-reviewed-frame': '',
    referrerPolicy: 'no-referrer', className: 'block h-full w-full border-0 pt-(--page-top)',
  })
}

let held: { parts: ReturnType<typeof windowParts>; reviewed?: readonly ReviewedScreen[]; catalog: IntegrationCatalog; frames: Map<string, ComponentType>; screens: readonly PartScreen[] } | null = null

/** Every screen of every part, in the order of their folders and of their manifests. A screen with no drawing is left out. */
export function partScreens(): readonly PartScreen[] {
  const parts = windowParts()
  const { integrationCatalog: catalog, reviewedScreens: reviewed } = hostStore.getState()
  if (held?.parts === parts && held.reviewed === reviewed && held.catalog === catalog) return held.screens
  const screens = parts.filter(part => integrationRunning(catalog, part.manifest.id)).flatMap((part) =>
    (part.screens ?? []).flatMap((drawn): PartScreen[] => {
      const named = part.manifest.screens.find(({ id }) => id === drawn.id)
      return named ? [{ integration: part.manifest.id, ...named, icon: drawn.icon, component: drawn.component }] : []
    }),
  )
  const frames = new Map<string, ComponentType>()
  for (const screen of reviewed ?? []) {
    if (!integrationRunning(catalog, screen.integration)) continue
    if (!/^http:\/\/127\.0\.0\.1:\d+\/reviewed-window\/[a-f0-9]{64}#/.test(screen.url) || screens.some(other => other.id === screen.id)) continue
    // Preserve the iframe and its document when another integration is paused or resumed.
    const key = JSON.stringify([screen.url, screen.label])
    const component = held?.frames.get(key) ?? (() => createElement(ReviewedFrame, { screen }))
    frames.set(key, component)
    screens.push({ ...screen, icon: Puzzle, component, reviewedUrl: screen.url })
  }
  held = { parts, reviewed, catalog, frames, screens }
  return screens
}

export function partScreen(id: string): PartScreen | undefined {
  return partScreens().find((screen) => screen.id === id)
}

/** Whether a screen belongs to an integration's part: the screens the menu lists after Work, which the user can take out. */
export const isPartScreen = (id: string): boolean => partScreen(id) !== undefined
