import { invoke } from '@tauri-apps/api/core'
import { useEffect, useRef } from 'react'
import { useSlice } from '@/integration/use-slice.ts'
import { flushBrowserQueue } from '@/lib/native.ts'
import type { BrowserState } from '../protocol.ts'
import { run } from './commands.ts'

const MAX_FINISH_CHARS = 31_000

/** Keeps a batch JSON payload well within the 32 KB command limit without breaking JSON syntax. */
function packBatchResults(results: { do: string; ok: boolean; text: string }[]): string {
  const full = JSON.stringify(results)
  if (full.length <= MAX_FINISH_CHARS) return full
  const room = Math.max(512, Math.floor((MAX_FINISH_CHARS - 256) / Math.max(1, results.length)))
  const trimmed = results.map((item, idx) => {
    const cap = idx === results.length - 1 ? Math.max(room, 16_000) : Math.min(room, 1_500)
    return item.text.length > cap ? { ...item, text: `${item.text.slice(0, cap)}…` } : item
  })
  const packed = JSON.stringify(trimmed)
  if (packed.length <= MAX_FINISH_CHARS) return packed
  const last = results.at(-1)
  return JSON.stringify(last ? [{ ...last, text: last.text.slice(0, MAX_FINISH_CHARS - 200) }] : [])
}

/** Only a mounted, visible page takes work. The shell checks its unique webview label again before acting. */
export function CanvasNavigation({ owner, revision, scope }: { owner: string; revision: number; scope: string }) {
  const state = useSlice<BrowserState>('browser')
  const id = state?.navigation?.find(request => request.owner === owner && request.revision === revision)?.id
  const current = useRef(id)
  useEffect(() => {
    current.current = id
    if (!id) return
    const key = { id, owner }
    async function act() {
      const claimed = await run('browser.canvas.claim', key)
      if (!claimed) return
      try {
        await flushBrowserQueue()
        if (current.current !== id) throw Error('The canvas changed before this action.')
        if (Array.isArray(claimed)) {
          const results = await invoke<{ do: string; ok: boolean; text: string }[]>('browser_canvas_batch', { scope, actions: claimed })
          await run('browser.canvas.finish', { ...key, text: packBatchResults(results) })
        } else {
          const text = await invoke<string>('browser_canvas_action', { scope, action: claimed })
          await run('browser.canvas.finish', { ...key, text: text.slice(0, 32000) })
        }
      } catch (error) {
        await run('browser.canvas.finish', { ...key, failed: true, text: String(error).slice(0, 1000) })
      }
    }
    void act().catch(() => { /* A disconnected host expires the request; do not replay it. */ })
    return () => { current.current = undefined }
  }, [id, owner, scope])
  return null
}
