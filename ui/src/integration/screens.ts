import { Puzzle, type LucideIcon } from 'lucide-react'
import { createElement, useCallback, useEffect, useRef, type ComponentType } from 'react'
import { appearanceAttributes, readScreenAppearance } from '#shared/integration/screen-appearance.ts'
import { hostStore } from '../lib/host/client.ts'
import type { ReviewedScreen } from '#shared/protocol/messages.ts'
import type { ReviewedControlDescriptor } from '#shared/integration/manifest.ts'
import { reviewedControlsInvitation, type ReviewedControlReceipt, type ReviewedControlView } from '#shared/integration/reviewed-controls.ts'
import { durableTarget, markFor } from './agent-links.ts'
import { ReviewedFrameControls } from './reviewed-frame-controls.ts'
import { integrationRunning, runningParts, windowParts, type IntegrationCatalog } from './registry.ts'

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
  /** Static host-reviewed descriptors; bundled screens do not participate in the frame bridge. */
  controls?: readonly ReviewedControlDescriptor[]
}

interface MountedReviewedFrame {
  screen: ReviewedScreen
  bridge: ReviewedFrameControls
  source?: Window
}
const mountedReviewedFrames = new Map<HTMLIFrameElement, MountedReviewedFrame>()

/** Called only by the app-owned iframe's committed ref; teardown invalidates all document observations. */
export function mountReviewedFrameControls(node: HTMLIFrameElement, screen: ReviewedScreen): () => void {
  mountedReviewedFrames.get(node)?.bridge.disconnect()
  const mounted: MountedReviewedFrame = { screen, bridge: new ReviewedFrameControls(screen.integration, screen.id, screen.controls ?? []) }
  mountedReviewedFrames.set(node, mounted)
  return () => {
    if (mountedReviewedFrames.get(node) === mounted) mountedReviewedFrames.delete(node)
    mounted.bridge.disconnect()
  }
}

/** Source is the app's actual opaque sandbox. The transferred port is tied to this load, not its persistent WindowProxy. */
export function loadReviewedFrameControls(node: HTMLIFrameElement): void {
  const mounted = mountedReviewedFrames.get(node)
  if (!mounted) return
  const { screen, bridge } = mounted
  bridge.disconnect()
  const own = node.contentWindow
  mounted.source = own ?? undefined
  if (!node.isConnected || !own || !screen.controls?.length || node.getAttribute('src') !== screen.url || node.getAttribute('sandbox') !== 'allow-scripts') return
  const channel = new MessageChannel()
  bridge.connect(channel.port1)
  try {
    own.postMessage({ type: reviewedControlsInvitation }, '*', [channel.port2])
  } catch {
    channel.port2.close()
    bridge.disconnect()
  }
}

export function invalidateReviewedControlRefs(): void {
  for (const { bridge } of mountedReviewedFrames.values()) bridge.invalidate()
}

function frameObservation(id: string, screen: string, isCurrent: (frame: HTMLIFrameElement) => boolean) {
  const admitted = partScreens().find(row => row.integration === id && row.id === screen && row.reviewedUrl)
  const matches = [...mountedReviewedFrames].filter(([node, mounted]) => node.isConnected && mounted.screen.integration === id && mounted.screen.id === screen)
  const match = matches.length === 1 ? matches[0] : undefined
  const current = () => Boolean(match && admitted && match[0].isConnected && mountedReviewedFrames.get(match[0]) === match[1] &&
    partScreen(screen) === admitted && match[0].getAttribute('src') === admitted.reviewedUrl && match[1].screen.url === admitted.reviewedUrl &&
    match[0].contentWindow === match[1].source && match[0].getAttribute('sandbox') === 'allow-scripts' &&
    JSON.stringify(match[1].screen.controls) === JSON.stringify(admitted.controls) && isCurrent(match[0]))
  const empty: ReviewedControlView = { id, screen, status: admitted && !admitted.controls?.length ? 'not-opted-in' : 'not-observed', controls: [] }
  return { bridge: match?.[1].bridge, current, empty }
}

/** The central lane supplies the committed visible owner check; this adapter separately binds the mounted frame. */
export function inspectReviewedControls(id: string, screen: string, isCurrent: (frame: HTMLIFrameElement) => boolean): ReviewedControlView {
  const { bridge, current, empty } = frameObservation(id, screen, isCurrent)
  if (current() && bridge) return bridge.inspect(current)
  bridge?.invalidate()
  return empty
}

export async function chooseReviewedControl(id: string, screen: string, ref: string, isCurrent: (frame: HTMLIFrameElement) => boolean): Promise<ReviewedControlReceipt> {
  const { bridge, current, empty } = frameObservation(id, screen, isCurrent)
  if (!current() || !bridge) {
    bridge?.invalidate()
    return { status: 'unavailable', view: empty }
  }
  return bridge.choose(ref, current)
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
  const attach = useCallback((node: HTMLIFrameElement | null) => {
    if (!node) return
    frame.current = node
    const dispose = mountReviewedFrameControls(node, screen)
    return () => {
      if (frame.current === node) frame.current = null
      dispose()
    }
  }, [screen])
  // An opaque sandbox needs '*'. Send only display values or a fresh, credential-free port to this exact iframe.
  const showAppearance = () => frame.current?.contentWindow?.postMessage(readScreenAppearance(document.documentElement), '*')
  const loaded = () => {
    showAppearance()
    if (frame.current) loadReviewedFrameControls(frame.current)
  }
  useEffect(() => {
    const observer = new MutationObserver(showAppearance)
    observer.observe(document.documentElement, { attributes: true, attributeFilter: appearanceAttributes })
    const listen = (event: MessageEvent) => {
      const own = frame.current?.contentWindow
      if (own && screen.agentLinks && event.source === own && frame.current?.isConnected) {
        const current = () => frame.current?.contentWindow === own && frame.current.isConnected && frame.current.getAttribute('src') === screen.url
        const clicked = document.activeElement === frame.current && navigator.userActivation?.isActive === true
        const target = durableTarget(event, own, clicked, hostStore.getState().snapshot.hobkins ?? [])
        if (target) void import('../app/view-store.ts').then(({ useView }) => {
          if (current() && useView.getState().screen === screen.id) useView.getState().openAgentCanvas(target)
        })
        if (event.data?.type === 'hobkin:agent-marks' && Array.isArray(event.data.ids) && event.data.ids.length <= 48 && event.ports[0]) {
          const port = event.ports[0]
          void import('../features/settings/store.ts').then(({ useSettings }) => {
            if (!current()) return
            const { pet, customPets } = useSettings.getState()
            port.postMessage(event.data.ids.map((id: string) => markFor(id, pet, customPets)))
          }).finally(() => port.close())
        }
      }
      const text = own ? askFromFrame(event, own) : null
      // Dynamic, because Widgets reaches back to this module through the chat and view stores.
      if (text) void import('../features/home/Widgets.tsx').then(({ askHobkin }) => askHobkin(text))
    }
    window.addEventListener('message', listen)
    return () => {
      observer.disconnect()
      window.removeEventListener('message', listen)
    }
  }, [screen])
  return createElement('iframe', {
    ref: attach, onLoad: loaded, title: screen.label, src: screen.url, sandbox: 'allow-scripts',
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
  const active = runningParts(catalog, parts)
  const screens = active.flatMap((part) =>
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
    const key = JSON.stringify([screen.integration, screen.id, screen.url, screen.label, screen.controls, screen.agentLinks])
    const component = held?.frames.get(key) ?? (() => createElement(ReviewedFrame, { screen }))
    frames.set(key, component)
    screens.push({ ...screen, icon: Puzzle, component, reviewedUrl: screen.url })
  }
  // Opt-in features follow installed pages, preserving both groups' existing order.
  const trials = new Set(active.filter(part => part.manifest.experimental).map(part => part.manifest.id))
  if (trials.size) screens.sort((a, b) => Number(trials.has(a.integration)) - Number(trials.has(b.integration)))
  held = { parts, reviewed, catalog, frames, screens }
  return screens
}

export function partScreen(id: string): PartScreen | undefined {
  return partScreens().find((screen) => screen.id === id)
}

/** Whether a screen belongs to an integration's part: the screens the menu lists after Work, which the user can take out. */
export const isPartScreen = (id: string): boolean => partScreen(id) !== undefined
