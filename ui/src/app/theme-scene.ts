import type { Palette } from '#shared/protocol/appearance.ts'
import { RESTING_PACE, SCENE_PACE, SCENE_PATH, readSceneMessage, sceneStrength, type SceneColors, type SceneReport, type ToScene } from '#shared/protocol/theme-scene.ts'
import type { ThemeStyle } from '#shared/protocol/theme-style.ts'
import { CLOSED, TICK_MS, sceneNext, type SceneEffect, type SceneEvent } from './theme-scene-life.ts'
import type { Stage } from './theme-stage.ts'

/**
 * Shows a theme's scene behind the window (084-theme-styles): a page of the host's in a frame that may only run
 * scripts, with the theme's code in it. The code draws on a thread of its own, so nothing it does can hold the window
 * up, and all the two share is the few messages of `theme-scene.ts` in shared/protocol. When it opens, restarts and
 * stops is `theme-scene-life.ts`.
 */

/** A scene as the window shows it: the style's, and the palettes whose text has to read over it. */
export type ShownScene = NonNullable<ThemeStyle['scene']> & { palettes: readonly Palette[] }

export interface SceneWindow {
  window: EventTarget
  document: Pick<Document, 'createElement'> & { body: Pick<HTMLElement, 'append'> }
  stage: Stage
  host: {
    /** `http://127.0.0.1:<port>`, or null while there is no connection. */
    address(): string | null
    code(id: string): Promise<string>
    report(report: SceneReport): void
    /** Hears each time a connection opens, until the returned function stops it. */
    onOpen(opened: () => void): () => void
  }
}

export interface SceneKeeper {
  /** Shows a scene, or none. The one already shown goes on. */
  show(scene: ShownScene | null, colors?: SceneColors): void
  /** The theme's colors moved: the scene goes with them. */
  color(colors: SceneColors): void
}

export function sceneKeeper({ window, document, stage, host }: SceneWindow): SceneKeeper {
  let scene: ShownScene | null = null
  let code = ''
  let address = ''
  let colors: SceneColors = {}
  let frame: HTMLIFrameElement | null = null
  let life = CLOSED
  /** The pace it was told last. */
  let pace = 0
  /** How strong it shows, 0 to 1: as strong as the brightest picture seen of it so far lets text read. */
  let strength = 1
  let looks: ReturnType<typeof setInterval> | undefined
  let release: () => void = () => {}

  const tell = (message: ToScene) => frame?.contentWindow?.postMessage(message, '*')
  const paceNow = () => Math.min(scene?.pace ?? SCENE_PACE, stage.resting() ? RESTING_PACE : Infinity)

  const act: Record<SceneEffect, () => void> = {
    'add page'() {
      strength = 1
      frame = document.createElement('iframe')
      dress(frame, scene!)
      frame.setAttribute('src', `${address}${SCENE_PATH}`)
      document.body.append(frame)
    },
    'remove page'() {
      frame?.remove()
      frame = null
    },
    start() {
      pace = paceNow()
      tell({ start: { code, colors, sharpness: scene!.sharpness ?? 1, pace, moving: life.moving } })
    },
    move() {
      pace = paceNow()
      tell({ move: pace })
    },
    hold: () => tell({ hold: true }),
    ask: () => tell({ ask: true }),
    show() {
      frame!.style.opacity = `calc(var(--hb-opacity, 1) * ${strength})`
    },
    report: () => host.report({ id: scene!.code, drawing: life.phase === 'running', ...(life.why ? { words: life.why } : {}) }),
  }

  const happen = (event: SceneEvent) => {
    const [next, effects] = sceneNext(life, event)
    life = next
    for (const effect of effects) act[effect]()
    const moves = life.phase === 'running' && life.moving
    if (moves && pace !== paceNow()) act.move()

    // One that holds has nothing to answer, so nothing looks after it.
    const looking = life.phase === 'opening' || life.phase === 'starting' || moves
    if (looking === (looks !== undefined)) return
    clearInterval(looks)
    looks = looking ? setInterval(() => happen({ type: 'look' }), TICK_MS) : undefined
  }
  const onStage = () => happen({ type: 'moving', moving: !stage.still() && !stage.hidden() })
  const onMessage = (event: Event) => {
    const { source, data } = event as MessageEvent
    if (!frame || source !== frame.contentWindow) return
    const said = readSceneMessage(data)
    if (!said) return
    if (said.scene === 'seen') return see(said.pixels)
    happen(said.scene === 'failed' ? { type: 'failed', words: said.words } : { type: said.scene })
  }
  const see = (pixels: Uint8ClampedArray) => {
    const most = sceneStrength(pixels, scene!.palettes)
    if (most >= strength) return
    strength = most
    if (life.phase === 'running') act.show()
  }

  /** The page opens once its code is here. Without it, or without a host, the next connection tries again. */
  const open = async () => {
    const asked = scene!
    const read = await host.code(asked.code).catch(() => null)
    const at = host.address()
    if (read === null || !at || scene !== asked || life.phase !== 'closed') return
    code = read
    address = at
    onStage()
    happen({ type: 'open' })
  }
  const onOpen = () => {
    if (life.phase === 'closed') return void open()
    address = host.address() ?? address
    happen({ type: 'host' })
    // A host that started again has not heard of it.
    if (life.phase === 'running' || life.phase === 'stopped') act.report()
  }

  const close = () => {
    release()
    release = () => {}
    happen({ type: 'close' })
    scene = null
  }
  const color = (next: SceneColors) => {
    if (JSON.stringify(next) === JSON.stringify(colors)) return
    colors = next
    if (life.phase === 'running') tell({ colors })
  }

  return {
    show(next, nextColors = {}) {
      if (next && scene && JSON.stringify(next) === JSON.stringify(scene)) return color(nextColors)
      if (scene) close()
      if (!next) return
      scene = next
      colors = nextColors
      window.addEventListener('message', onMessage)
      const stops = [stage.watch(onStage), host.onOpen(onOpen), () => window.removeEventListener('message', onMessage)]
      release = () => stops.forEach((stop) => stop())
      void open()
    },
    color,
  }
}

/** Behind the window's content and over its background, where no pointer, key or reader finds it. */
function dress(frame: HTMLIFrameElement, { width, height, edge = 'top' }: ShownScene): void {
  frame.setAttribute('sandbox', 'allow-scripts')
  frame.setAttribute('referrerpolicy', 'no-referrer')
  frame.setAttribute('aria-hidden', 'true')
  frame.setAttribute('tabindex', '-1')
  frame.inert = true
  Object.assign(frame.style, {
    position: 'fixed',
    left: '0',
    [edge]: '0',
    width: width === undefined ? '100%' : `min(100%, ${width}px)`,
    height: height === undefined ? '100%' : `${height}px`,
    border: '0',
    zIndex: '-1',
    pointerEvents: 'none',
    // The scheme its page says too. Where the two differ, WebKit puts a solid background behind the page.
    colorScheme: 'light',
    opacity: '0',
    transition: 'opacity 1.2s ease',
  })
}
