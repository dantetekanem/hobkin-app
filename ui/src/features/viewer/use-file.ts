import { useEffect, useState } from 'react'
import { useStore } from 'zustand'
import type { FileContent } from '#shared/protocol/files.ts'
import { hostStore, useHasHost } from '@/lib/host/index.ts'
import { keptImage, readPreview } from './shown-file.ts'

export type FileState =
  | { status: 'loading' }
  | { status: 'ready'; file: FileContent; checking?: true }
  /** The file cannot be shown, and why, in plain words. */
  | { status: 'refused'; reason: string }

/** Draw a held image immediately, but always check the current file before declaring the sheet complete. */
export function useFile(path: string | null): FileState {
  const hasHost = useHasHost()
  const epoch = useStore(hostStore, state => state.epoch)
  const home = useStore(hostStore, state => state.home)
  const [source] = useState(() => ({ epoch, home }))
  const currentOwner = epoch === source.epoch && home === source.home
  const [state, setState] = useState<{ path: string | null; value: FileState }>({ path: null, value: { status: 'loading' } })

  useEffect(() => {
    if (path === null || !hasHost || !currentOwner) return
    let current = true
    setState({ path, value: { status: 'loading' } })
    readPreview(path).then(
      (file) => current && setState({ path, value: { status: 'ready', file } }),
      (error: unknown) => current && setState({ path, value: { status: 'refused', reason: error instanceof Error ? error.message : String(error) } }),
    )
    return () => {
      current = false
    }
  }, [path, hasHost, currentOwner])

  if (!currentOwner) return { status: 'refused', reason: 'The connected home changed. Open this file again from its source.' }
  if (path !== null && !hasHost) return { status: 'refused', reason: 'Files open once Hobkin is connected. This window is showing sample data.' }
  // The answer for another file is never shown for this one.
  if (state.path === path && state.value.status !== 'loading') return state.value
  const picture = path && keptImage(path)
  return picture ? { status: 'ready', file: picture, checking: true } : { status: 'loading' }
}
