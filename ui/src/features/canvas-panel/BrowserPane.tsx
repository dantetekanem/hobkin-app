import { useBrowserChrome } from './browser-chrome.ts'
import { useCanvasToolbar } from './toolbar.tsx'
import { useIsPresent } from 'motion/react'
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, ExternalLink, KeyRound, LoaderCircle, RotateCw, Search, X } from 'lucide-react'
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { MAIN_CANVAS } from '#shared/protocol/canvas.ts'
import { useAgentDrags } from '@/app/agent-drag.ts'
import { focusQuoteBox } from '@/app/focus.ts'
import { useAgent } from '@/app/running-agents.ts'
import { useStill } from '@/app/still.ts'
import { addQuote } from '@/features/selection/quotes.ts'
import { hostStore } from '@/lib/host/index.ts'
import { sameFields } from '@/lib/host/frame.ts'
import { shell, type BrowserShell, type BrowserShown, type OnePasswordCandidate } from '@/lib/native.ts'
import { useRunningParts } from '@/integration/use-running-parts.ts'
import './canvas-control.css'
import { canvasSource, quoteTargetOf } from './comments.ts'
import { PanelButton } from './PanelButton.tsx'
import { addressFrom, areaOf, barOf, covered, createBrowserSessions, nativeShown, supportsOnePassword, type NativeView } from './browser.ts'
import { canvasNow } from './controls.ts'
import { isOpen } from './rules.ts'
import { useCanvasBoards } from './store.ts'
import { useCanvasControl } from './control.ts'
import { everyWhileVisible, followArea } from './placement.ts'

/** The shell's browser, once it has said whether it has one. Asked when this module first loads, so it is known by the time a page opens. */
let known: BrowserShell | null = null
void shell().then((offered) => {
  known = offered.browser
})

// The shell is shared by every pane. Host updates can retire a page even while its owner is off screen.
let sessions: ReturnType<typeof createBrowserSessions> | undefined
function sessionsFor(browser: BrowserShell) {
  if (sessions) return sessions
  const pool = createBrowserSessions(browser, (owner) => {
    const canvas = canvasNow(owner)
    return isOpen(canvas) && canvas.kind !== 'drawing' ? { url: canvas.url, visit: canvas.revision ?? 0 } : undefined
  })
  const host = hostStore.subscribe(pool.prune)
  const boards = useCanvasBoards.subscribe(pool.prune)
  import.meta.hot?.dispose(() => { host(); boards() })
  return sessions = pool
}

/** The canvas's browser when the shell has it, or null: the canvas then frames pages as before. */
export function useShellBrowser(): BrowserShell | null {
  const [browser, setBrowser] = useState(known)
  useEffect(() => {
    let mounted = true
    void shell().then((offered) => {
      if (mounted) setBrowser(offered.browser)
    })
    return () => {
      mounted = false
    }
  }, [])
  return browser
}

/** The keyboard goes back to the canvas's area, where a second Escape closes the canvas. */
const focusEnclosingBoard = (from: Element) => from.closest<HTMLElement>('[data-canvas-board]')?.focus()

/**
 * A page canvas as a real browser (_specs/036-canvas-browser): the bar has Back, Forward, Reload, an address field and
 * Open in the browser, and the page shows in a native webview the shell lays exactly over the page area. Close is in the
 * menu's canvas group (040-canvas-board). A native view draws over everything, so it hides whenever anything covers the
 * area or the canvas is leaving. What the user browses to stays here: hobkin's canvas keeps the page hobkin showed.
 */
export function BrowserPane({ owner, agent, browser, url, title, revision, onEscape, onOpenInBrowser }: {
  owner: string
  /** Window agent id when shown in an agent split, used to name the agent controlling the browser. */
  agent?: string
  browser: BrowserShell
  url: string
  title: string | null
  revision: number | undefined
  /** Escape while the page has the keyboard, as the shell tells it: it acts as Escape in the canvas. */
  onEscape: () => void
  /** Null when there is no way to the Mac's browser. */
  onOpenInBrowser: ((page: string) => void) | null
}) {
  const present = useIsPresent()
  const parts = useRunningParts()
  const [scope] = useState(() => crypto.randomUUID())
  const [visible, setVisible] = useState(false)
  const still = useStill()
  const agentDragging = useAgentDrags((state) => state.drag !== null)
  const ownerAgent = useAgent(owner === MAIN_CANVAS ? null : (agent ?? quoteTargetOf(owner)))
  const control = useCanvasControl(owner)
  const area = useRef<HTMLDivElement | null>(null)
  const view = useRef<NativeView | null>(null)
  const [shown, setShown] = useState<BrowserShown | null>(null)
  const [editing, setEditing] = useState<string | null>(null)
  const [refusal, setRefusal] = useState<string | null>(null)
  const [onePasswordBusy, setOnePasswordBusy] = useState(false)
  const [onePasswordChoices, setOnePasswordChoices] = useState<OnePasswordCandidate[] | null>(null)
  const [onePasswordNote, setOnePasswordNote] = useState<string | null>(null)
  const [findOpen, setFindOpen] = useState(false)
  const [findQuery, setFindQuery] = useState('')
  const [findCount, setFindCount] = useState<number | null>(null)
  const findInputRef = useRef<HTMLInputElement | null>(null)
  const [zoomPct, setZoomPct] = useState<number | null>(null)
  const bar = barOf({ url, title, shown, editing })
  const addressRef = useBrowserChrome<HTMLInputElement>('address', present && visible)
  const dismissChoices = useCallback(() => setOnePasswordChoices(null), [])
  const dismissStatus = useCallback(() => setOnePasswordNote(null), [])
  const dismissChoicesRef = useBrowserChrome<HTMLButtonElement>('dismiss-choices', present && visible && !onePasswordBusy && onePasswordChoices !== null, dismissChoices)
  const dismissStatusRef = useBrowserChrome<HTMLButtonElement>('dismiss-status', present && visible && !onePasswordBusy && onePasswordNote !== null, dismissStatus)
  const canOnePassword = Boolean(browser.listOnePassword && browser.fillOnePassword && supportsOnePassword(bar.opens))

  // What the pane wants of the native view, read at each look.
  const wanted = useRef({ url, visit: revision ?? 0, present, dragging: agentDragging })
  wanted.current = { url, visit: revision ?? 0, present, dragging: agentDragging }
  const following = useRef<{ cue(): void } | null>(null)
  const syncNow = useRef<(() => void) | null>(null)

  // The pane owns placement and control, not the lifetime of the page. Follow the area and whether anything covers it,
  // looked at when something can have changed that and every frame only while something moves (placement.ts). Only a
  // change reaches the shell.
  useEffect(() => {
    const element = area.current
    const native = sessionsFor(browser).attach(owner, scope)
    view.current = native
    // The first look always counts as a change, so the pane also looks on the frame after it, once the slide of the
    // screen it arrives with has started and shows as running.
    let placed = ''
    const look = () => {
      const at = element ? areaOf(element.getBoundingClientRect(), { width: innerWidth, height: innerHeight }) : null
      const ours = ({ x, y }: { x: number; y: number }) => {
        const hit = document.elementFromPoint(x, y)
        return hit !== null && element?.contains(hit) === true
      }
      const show = at !== null && nativeShown({ open: wanted.current.present, covered: wanted.current.dragging || covered(at, ours), area: at })
      setVisible(show)
      void native.sync({ url: wanted.current.url, visit: wanted.current.visit, area: show ? at : null })
      const now = show ? `${at.x},${at.y},${at.width},${at.height}` : 'hidden'
      const changed = now !== placed
      placed = now
      return changed
    }
    const follow = element ? followArea(element, look) : null
    following.current = follow
    syncNow.current = () => { look() }
    return () => {
      syncNow.current = null
      follow?.stop()
      following.current = null
      view.current = null
      void native.close()
    }
  }, [browser, owner, scope])

  // Navigate synchronously in layout phase when Hobkin updates URL/revision so child CanvasNavigation's
  // useEffect queue flush always observes the new browser_navigate call before running actions.
  // Also hide the native webview synchronously when an agent drag starts so the drop preview stays on top.
  useLayoutEffect(() => {
    syncNow.current?.()
  }, [url, revision, agentDragging])

  // The pane leaving, drag ending, or a status bar opening/closing is looked at on the next frame.
  useEffect(() => {
    following.current?.cue()
  }, [present, url, revision, agentDragging, onePasswordChoices, onePasswordNote, refusal, control.active, findOpen])

  // Clear Hobkin's in-page cursor and top glow cleanly once the control session ends.
  const wasControlled = useRef(false)
  useEffect(() => {
    if (wasControlled.current && !control.active) {
      void browser.clearVisual?.(scope).catch(() => {})
    }
    wasControlled.current = control.active
  }, [browser, control.active, scope])

  // What the browser shows: as it says, and once a second while the window is visible, since a page can change its
  // address without loading.
  useEffect(() => {
    let mounted = true
    // The once-a-second look mostly finds the page as it was: the pane draws again only when it changed.
    const take = (next: BrowserShown | null) => {
      if (mounted && next && view.current?.owns() && (!next.scope || next.scope === scope)) {
        setShown((held) => (sameFields(held, next) ? held : next))
      }
    }
    const stop = browser.onShown(take)
    const stopReading = everyWhileVisible(1000, () => void browser.shown().then(take, () => {}))
    return () => {
      mounted = false
      stopReading()
      void stop.then((unlisten) => unlisten(), () => {})
    }
  }, [browser, scope])

  // The page keeps its own keys, and the shell tells the window of an Escape there without taking it from the page. A
  // shell from before it never tells.
  const escape = useRef(onEscape)
  escape.current = onEscape
  useEffect(() => {
    const stop = browser.onKey(({ key }) => {
      if (key === 'Escape' && wanted.current.present && view.current?.owns()) escape.current()
    })
    return () => void stop.then((unlisten) => unlisten(), () => {})
  }, [browser])

  // Comment on words selected in the page, from the menu the shell draws over them there (097-canvas-selection-comments):
  // they wait above the message box of the hobkin whose canvas this is, which takes the keyboard. The shell has already
  // moved the keyboard out of the page. A shell from before it never tells.
  const whose = useRef(owner)
  whose.current = owner
  useEffect(() => {
    const stop = browser.onComment?.(({ text, url: address }) => {
      if (!wanted.current.present || !view.current?.owns()) return
      const target = quoteTargetOf(whose.current)
      if (addQuote(target, text, canvasSource('page', null, address))) focusQuoteBox(target)
    })
    return () => void stop?.then((unlisten) => unlisten(), () => {})
  }, [browser])

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Escape') {
      // Back to the canvas, without closing it.
      event.preventDefault()
      setEditing(null)
      setRefusal(null)
      focusEnclosingBoard(event.currentTarget)
    } else if (event.key === 'Enter') {
      event.preventDefault()
      const typed = addressFrom(event.currentTarget.value)
      if ('refused' in typed) {
        setRefusal(typed.refused)
        return
      }
      setRefusal(null)
      setEditing(null)
      void view.current?.go(typed.url)
      focusEnclosingBoard(event.currentTarget)
    }
  }

  // Clear stale 1Password picker/messages and find count when navigating to another page.
  const currentShownUrl = shown?.url ?? url
  useEffect(() => {
    setOnePasswordChoices(null)
    setOnePasswordNote(null)
    setFindCount(null)
  }, [currentShownUrl])

  const closeFind = useCallback(() => {
    setFindOpen(false)
    setFindCount(null)
    void browser.find?.({ clear: true }).catch(() => {})
  }, [browser])

  const runFind = useCallback((query: string, backwards = false) => {
    if (!browser.find) return
    const trimmed = query.trim()
    if (!trimmed) {
      setFindCount(null)
      void browser.find({ clear: true }).catch(() => {})
      return
    }
    void browser.find({ text: trimmed, backwards }).then(
      (res) => setFindCount(res.count),
      () => setFindCount(0),
    )
  }, [browser])

  const applyZoom = useCallback((action: 'in' | 'out' | 'reset') => {
    if (!browser.zoom) return
    void browser.zoom(action).then(
      (factor) => setZoomPct(Math.abs(factor - 1) < 0.01 ? null : Math.round(factor * 100)),
      () => {},
    )
  }, [browser])

  // Keyboard shortcuts while the canvas board or find bar is focused: Cmd+F (find), Cmd+=/-/0 (zoom).
  useEffect(() => {
    if (!present || !visible) return
    const onWindowKeyDown = (event: globalThis.KeyboardEvent) => {
      if (!event.metaKey || event.ctrlKey || event.altKey) return
      const target = event.target as Element | null
      const inCanvas = Boolean(target?.closest?.('[data-canvas-board]'))
      if (!inCanvas) return
      if (event.key.toLowerCase() === 'f' && browser.find) {
        event.preventDefault()
        setFindOpen(true)
        requestAnimationFrame(() => {
          findInputRef.current?.focus()
          findInputRef.current?.select()
        })
      } else if ((event.key === '=' || event.key === '+') && browser.zoom) {
        event.preventDefault()
        applyZoom('in')
      } else if (event.key === '-' && browser.zoom) {
        event.preventDefault()
        applyZoom('out')
      } else if (event.key === '0' && browser.zoom) {
        event.preventDefault()
        applyZoom('reset')
      }
    }
    window.addEventListener('keydown', onWindowKeyDown)
    return () => window.removeEventListener('keydown', onWindowKeyDown)
  }, [applyZoom, browser.find, browser.zoom, present, visible])

  const fillOnePassword = async (item?: string) => {
    if (!browser.fillOnePassword || onePasswordBusy) return
    setOnePasswordBusy(true)
    setOnePasswordChoices(null)
    setOnePasswordNote(null)
    try {
      const note = await browser.fillOnePassword(scope, item, false)
      setOnePasswordNote(note)
    } catch (error) {
      setOnePasswordNote(error instanceof Error ? error.message : String(error))
    } finally {
      setOnePasswordBusy(false)
    }
  }

  const startOnePassword = async () => {
    if (!browser.listOnePassword || !browser.fillOnePassword || onePasswordBusy) return
    setOnePasswordBusy(true)
    setOnePasswordChoices(null)
    setOnePasswordNote(null)
    try {
      const matches = await browser.listOnePassword(scope)
      if (matches.length === 0) {
        setOnePasswordNote('No 1Password login matched this site.')
      } else if (matches.length === 1 && matches[0]) {
        const note = await browser.fillOnePassword(scope, matches[0].id, false)
        setOnePasswordNote(note)
      } else {
        setOnePasswordChoices(matches)
      }
    } catch (error) {
      setOnePasswordNote(error instanceof Error ? error.message : String(error))
    } finally {
      setOnePasswordBusy(false)
    }
  }

  const release = () => { control.release(); void browser.clearVisual?.(scope).catch(() => {}) }
  const releaseRef = useCanvasToolbar("release", release, control.active && present && visible)
  return (
    <>
      {present && visible && parts.map(({ manifest, canvasNavigation: Navigation }) =>
        Navigation ? <Navigation key={manifest.id} owner={owner} revision={revision ?? 0} scope={scope} /> : null)}
      <header className="relative z-10 flex h-10 shrink-0 items-center gap-1 border-b border-border pr-1.5 pl-2">
        <PanelButton label="Back" canvasAction="back" canvasReady={present && visible && !!view.current} disabled={!bar.back} onClick={() => void view.current?.back()}>
          <ArrowLeft className="size-3.5" />
        </PanelButton>
        <PanelButton label="Forward" canvasAction="forward" canvasReady={present && visible && !!view.current} disabled={!bar.forward} onClick={() => void view.current?.forward()}>
          <ArrowRight className="size-3.5" />
        </PanelButton>
        <PanelButton label="Reload" canvasAction="reload" canvasReady={present && visible && !!view.current} onClick={() => void view.current?.reload()}>
          <RotateCw className={`size-3.5 ${bar.loading && !still ? 'animate-spin' : ''}`} />
        </PanelButton>
        <span className="ml-1 max-w-[35%] min-w-0 shrink truncate text-[13px] font-medium" title={bar.label}>
          {bar.label}
        </span>
        <input
          ref={addressRef}
          aria-label="Address"
          value={bar.field}
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          onFocus={(event) => {
            setEditing(bar.field)
            event.currentTarget.select()
          }}
          onChange={(event) => {
            setEditing(event.currentTarget.value)
            setRefusal(null)
          }}
          onBlur={() => setEditing(null)}
          onKeyDown={onKeyDown}
          className="ml-1 h-7 min-w-0 flex-1 rounded-full bg-surface-2 px-3 text-[12.5px] text-muted-foreground outline-none focus:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
        />
        {zoomPct !== null ? (
          <button
            type="button"
            title="Reset zoom (⌘0)"
            onClick={() => applyZoom('reset')}
            className="shrink-0 rounded-full bg-surface-2 px-2 py-0.5 text-[11px] text-muted-foreground transition-colors hover:text-foreground"
          >
            {zoomPct}%
          </button>
        ) : null}
        {canOnePassword ? (
          <PanelButton
            label={onePasswordBusy ? 'Unlocking 1Password…' : 'Fill with 1Password'}
            disabled={onePasswordBusy}
            browserPasswordReady={present && visible && !onePasswordBusy}
            onClick={() => void startOnePassword()}
          >
            {onePasswordBusy ? (
              <LoaderCircle className={`size-3.5 ${!still ? 'animate-spin' : ''}`} />
            ) : (
              <KeyRound className="size-3.5" />
            )}
          </PanelButton>
        ) : null}
        {onOpenInBrowser ? (
          <PanelButton label="Open in the browser" canvasAction="external" canvasReady={present && visible && !!view.current} onClick={() => onOpenInBrowser(bar.opens)}>
            <ExternalLink className="size-3.5" />
          </PanelButton>
        ) : null}
      </header>
      {control.active ? (
        <div
          role="status"
          aria-live="polite"
          data-live={control.live ? 'true' : undefined}
          className="cb-control-bar relative z-10 flex h-7 shrink-0 items-center gap-2 px-3 text-[12px]"
        >
          <span aria-hidden="true" className="cb-control-dot size-2 shrink-0 rounded-full" />
          <span className="min-w-0 shrink truncate font-medium text-foreground">Being controlled by {ownerAgent?.title ?? 'Hobkin'}</span>
          {control.label ? <span className="min-w-0 truncate text-muted-foreground">· {control.label}</span> : null}
          <button
            type="button"
            ref={releaseRef} onClick={release}
            className="ml-auto shrink-0 rounded-full px-2 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-surface-2 hover:text-foreground"
          >
            Release
          </button>
        </div>
      ) : null}
      {refusal ? (
        <p role="status" className="flex h-7 shrink-0 items-center border-b border-border px-4 text-[12px] text-muted-foreground">
          {refusal}
        </p>
      ) : null}
      {onePasswordChoices ? (
        <div role="region" aria-label="Choose 1Password login" className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-border bg-surface-2/60 px-3 py-1.5 text-[12px]">
          <span className="text-muted-foreground">1Password:</span>
          {onePasswordChoices.map((candidate) => (
            <button
              key={candidate.id}
              type="button"
              disabled={onePasswordBusy}
              onClick={() => void fillOnePassword(candidate.id)}
              className="rounded-full bg-background px-2.5 py-0.5 text-foreground shadow-xs ring-1 ring-border transition-colors hover:bg-surface-2 focus-visible:ring-2 focus-visible:ring-ring"
            >
              {candidate.title}
              {candidate.username ? ` · ${candidate.username}` : ''}
            </button>
          ))}
          <button
            type="button"
            ref={dismissChoicesRef}
            aria-label="Dismiss 1Password choices"
            onClick={() => setOnePasswordChoices(null)}
            className="ml-auto rounded-full p-0.5 text-muted-foreground hover:text-foreground"
          >
            <X className="size-3.5" />
          </button>
        </div>
      ) : null}
      {onePasswordNote ? (
        <div role="status" className="flex min-h-7 shrink-0 items-center justify-between gap-2 border-b border-border px-3 py-1 text-[12px] text-muted-foreground">
          <span className="min-w-0 truncate">{onePasswordNote}</span>
          <button
            type="button"
            ref={dismissStatusRef}
            aria-label="Dismiss 1Password status"
            onClick={() => setOnePasswordNote(null)}
            className="shrink-0 rounded-full p-0.5 text-muted-foreground hover:text-foreground"
          >
            <X className="size-3.5" />
          </button>
        </div>
      ) : null}
      {findOpen ? (
        <div role="search" aria-label="Find in page" className="relative z-10 flex h-8 shrink-0 items-center gap-1.5 border-b border-border bg-surface-2/60 px-3 text-[12px]">
          <Search className="size-3.5 shrink-0 text-muted-foreground" />
          <input
            ref={findInputRef}
            aria-label="Find in page"
            placeholder="Find in page…"
            value={findQuery}
            onChange={(event) => {
              const next = event.target.value
              setFindQuery(next)
              runFind(next, false)
            }}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.preventDefault()
                closeFind()
                focusEnclosingBoard(event.currentTarget)
              } else if (event.key === 'Enter') {
                event.preventDefault()
                runFind(findQuery, event.shiftKey)
              }
            }}
            className="h-6 min-w-0 flex-1 bg-transparent text-[12px] text-foreground outline-none placeholder:text-muted-foreground"
          />
          {findCount !== null ? (
            <span className="shrink-0 text-[11px] text-muted-foreground">
              {findCount === 0 ? 'No matches' : `${findCount} match${findCount === 1 ? '' : 'es'}`}
            </span>
          ) : null}
          <button
            type="button"
            aria-label="Previous match"
            onClick={() => runFind(findQuery, true)}
            className="rounded p-0.5 text-muted-foreground hover:bg-surface-2 hover:text-foreground"
          >
            <ArrowUp className="size-3.5" />
          </button>
          <button
            type="button"
            aria-label="Next match"
            onClick={() => runFind(findQuery, false)}
            className="rounded p-0.5 text-muted-foreground hover:bg-surface-2 hover:text-foreground"
          >
            <ArrowDown className="size-3.5" />
          </button>
          <button
            type="button"
            aria-label="Close find bar"
            onClick={closeFind}
            className="rounded p-0.5 text-muted-foreground hover:bg-surface-2 hover:text-foreground"
          >
            <X className="size-3.5" />
          </button>
        </div>
      ) : null}
      {/* The native view lies exactly over this. */}
      <div ref={area} data-canvas-browser-area aria-busy={bar.loading} className="relative min-h-0 flex-1 bg-background" />
    </>
  )
}
