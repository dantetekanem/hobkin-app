import { invoke } from '@tauri-apps/api/core'
import { getCurrentWebview } from '@tauri-apps/api/webview'
import { useEffect } from 'react'
import { canvasShowingNow } from '@/features/canvas-panel/controls.ts'
import { hostStore } from '@/lib/host/index.ts'
import { inMacWindow } from '@/lib/native.ts'
import { windowUpdates } from '@/lib/window-updates.ts'
import type { RoutineResult } from '../protocol.ts'
import { createBackgroundBrowserDispatcher } from './background-dispatcher.ts'
import { run } from './commands.ts'
import { isVisibleCanvasMounted, subscribeVisibleCanvas } from './visibility.ts'

function isMainMacWindow(): boolean {
  if (!inMacWindow() || typeof window === 'undefined' || window.top !== window) return false
  try {
    return getCurrentWebview().label === 'main'
  } catch {
    return false
  }
}

function subscribeWindowSignals(listener: () => void): () => void {
  if (typeof document === 'undefined' || typeof window === 'undefined') return () => {}
  document.addEventListener('visibilitychange', listener)
  window.addEventListener('blur', listener)
  window.addEventListener('focus', listener)
  window.addEventListener('pagehide', listener)
  return () => {
    document.removeEventListener('visibilitychange', listener)
    window.removeEventListener('blur', listener)
    window.removeEventListener('focus', listener)
    window.removeEventListener('pagehide', listener)
  }
}

let activeDispatcher: { stop(): void } | null = null

function ensureBackgroundBrowserDispatcher(): { stop(): void } | null {
  if (!isMainMacWindow()) return null
  if (activeDispatcher) return activeDispatcher
  activeDispatcher = createBackgroundBrowserDispatcher({
    getHostState: () => hostStore.getState(),
    subscribeHost: listener => hostStore.subscribe(listener),
    subscribeVisibleCanvas,
    isVisibleCanvasMounted,
    showingOwner: () => canvasShowingNow()?.owner ?? null,
    isDocumentVisible: () => typeof document === 'undefined' || document.visibilityState === 'visible',
    isDocumentFocused: () => typeof document === 'undefined' || typeof document.hasFocus !== 'function' || document.hasFocus(),
    subscribeWindowSignals,
    claimCanvas: key => run('browser.canvas.claim', key),
    finishCanvas: key => run('browser.canvas.finish', key),
    runBackgroundAction: args => invoke<string>('browser_canvas_background_action', args),
    runBackgroundBatch: args => invoke<{ do: string; ok: boolean; text: string }[]>('browser_canvas_background_batch', args),
    closeBackgroundCanvas: owner => invoke('browser_canvas_background_close', { owner }),
    holdWindowUpdates: () => windowUpdates.hold(),
    claimRoutine: key => run('browser.routine.claim', key),
    finishRoutine: key => run('browser.routine.finish', key),
    runRoutineStep: args => invoke<RoutineResult>('browser_routine_step', args),
    closeRoutine: lease => invoke('browser_routine_close', { lease }),
  })
  return activeDispatcher
}

// Start synchronously at module load in the main Mac window (like `app/nudge.ts`) so background Canvas
// and unattended Routine browser steps work even if Vite HMR or host updates arrive while hidden.
ensureBackgroundBrowserDispatcher()
import.meta.hot?.dispose(() => {
  activeDispatcher?.stop()
  activeDispatcher = null
})

/**
 * Mounted once at app root while the browser integration runs (Mac app only).
 * Delegates all work to the store-driven `createBackgroundBrowserDispatcher` singleton so hidden/occluded
 * macOS WebKit paint throttling can never stall background Canvas or isolated Routine browsing.
 */
export function BackgroundNavigation() {
  useEffect(() => {
    ensureBackgroundBrowserDispatcher()
  }, [])
  return null
}
