import { invoke } from '@tauri-apps/api/core'
import { useEffect, useLayoutEffect, useRef } from 'react'
import { useSlice } from '@/integration/use-slice.ts'
import { hostStore } from '@/lib/host/index.ts'
import { flushBrowserQueue } from '@/lib/native.ts'
import type { BrowserState, CanvasClaim } from '../protocol.ts'
import { run } from './commands.ts'
import {
  isVisibilityFallbackError,
  packBatchResults,
  registerVisibleCanvas,
  requiresForegroundCanvas,
  resolveBackgroundCanvasUrl,
} from './visibility.ts'

async function runInBackground(owner: string, url: string, revision: number, claimed: CanvasClaim): Promise<string> {
  if (Array.isArray(claimed)) {
    const results = await invoke<{ do: string; ok: boolean; text: string }[]>('browser_canvas_background_batch', {
      owner,
      url,
      revision,
      actions: claimed,
    })
    return packBatchResults(results)
  }
  const text = await invoke<string>('browser_canvas_background_action', {
    owner,
    url,
    revision,
    action: claimed,
  })
  return text.slice(0, 32000)
}

/**
 * Drives the visible native page while mounted and on screen. If the window hides/minimizes or the user
 * switches away mid-request while the host still has the same page revision open, seamlessly falls back
 * to the owner's dedicated background webview without mutating any parked foreground document.
 */
export function CanvasNavigation({ owner, revision, scope }: { owner: string; revision: number; scope: string }) {
  const state = useSlice<BrowserState>('browser')
  const request = state?.navigation?.find(item => item.owner === owner && item.revision === revision)
  const id = request?.id
  const requestUrl = request?.url
  const current = useRef(id)

  useLayoutEffect(() => registerVisibleCanvas(owner, revision), [owner, revision])

  useEffect(() => {
    current.current = id
    if (!id) return
    const key = { id, owner }
    async function act() {
      const claimed = await run('browser.canvas.claim', key)
      if (!claimed) return
      const fallbackIfPossible = async (foregroundError: unknown): Promise<boolean> => {
        if (requiresForegroundCanvas(claimed)) return false
        const url = resolveBackgroundCanvasUrl(hostStore.getState(), { owner, revision, url: requestUrl })
        if (!url) return false
        if (!isVisibilityFallbackError(foregroundError) && current.current === id) return false
        const text = await runInBackground(owner, url, revision, claimed)
        await run('browser.canvas.finish', { ...key, text })
        return true
      }

      try {
        await flushBrowserQueue()
        if (current.current !== id) {
          if (await fallbackIfPossible(Error('That canvas is no longer visible.'))) return
          throw Error('The canvas changed before this action.')
        }
        if (typeof document !== 'undefined' && document.visibilityState !== 'visible' && !requiresForegroundCanvas(claimed)) {
          if (await fallbackIfPossible(Error('That canvas is no longer visible.'))) return
        }
        if (Array.isArray(claimed)) {
          const results = await invoke<{ do: string; ok: boolean; text: string }[]>('browser_canvas_batch', { scope, actions: claimed })
          // Only fall back on step 0 visibility failure (zero actions mutated the foreground page).
          if (results.length === 1 && results[0] && !results[0].ok && isVisibilityFallbackError(results[0].text)) {
            if (await fallbackIfPossible(results[0].text)) return
          }
          await run('browser.canvas.finish', { ...key, text: packBatchResults(results) })
        } else {
          const text = await invoke<string>('browser_canvas_action', { scope, action: claimed })
          await run('browser.canvas.finish', { ...key, text: text.slice(0, 32000) })
        }
      } catch (error) {
        try {
          if (await fallbackIfPossible(error)) return
        } catch (bgError) {
          await run('browser.canvas.finish', { ...key, failed: true, text: String(bgError).slice(0, 1000) })
          return
        }
        await run('browser.canvas.finish', { ...key, failed: true, text: String(error).slice(0, 1000) })
      }
    }
    void act().catch(() => { /* A disconnected host expires the request; do not replay it. */ })
    return () => { current.current = undefined }
  }, [id, owner, revision, requestUrl, scope])
  return null
}
