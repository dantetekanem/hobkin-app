import { createStore } from 'zustand/vanilla'
import type { BackgroundCommandOutput } from '#shared/protocol/background-commands.ts'
import { CANCEL_CONFIRM_MS } from '@/features/schedules/actions.ts'

/**
 * What a row of the background commands list does: Stop, which asks in place as a schedule's Cancel does, and its
 * output, read only when the user opens it or presses Refresh. It holds what the user pressed and what the host
 * answered. How the command stands stays the snapshot's. Pure, so it is tested without a window or a host.
 */

export interface CommandSend {
  stop: (id: string) => Promise<unknown>
  output: (id: string) => Promise<BackgroundCommandOutput>
}

export interface CommandActionState {
  /** Stop was pressed once and waits for the second press. */
  armed: boolean
  /** The stop is on its way to the host. */
  sending: boolean
  /** Why the host refused the last stop. */
  refused: string | null
  open: boolean
  reading: boolean
  /** The last output read, kept while the next is read, and when it was. */
  read: { output: BackgroundCommandOutput; at: number } | null
  /** Why the last read failed. */
  unread: string | null
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))

export function createCommandActions({ id, send }: { id: string; send: CommandSend }) {
  const store = createStore<CommandActionState>(() => ({ armed: false, sending: false, refused: null, open: false, reading: false, read: null, unread: null }))
  let waiting: ReturnType<typeof setTimeout> | undefined

  const disarm = () => {
    clearTimeout(waiting)
    waiting = undefined
    if (store.getState().armed) store.setState({ armed: false })
  }

  /** The first press asks, and a second within ten seconds stops it. */
  const stop = async (): Promise<void> => {
    if (store.getState().sending) return
    if (!store.getState().armed) {
      store.setState({ armed: true, refused: null })
      waiting = setTimeout(disarm, CANCEL_CONFIRM_MS)
      return
    }
    disarm()
    store.setState({ sending: true })
    try {
      await send.stop(id)
    } catch (error) {
      store.setState({ refused: messageOf(error) })
    } finally {
      store.setState({ sending: false })
    }
  }

  const refresh = async (): Promise<void> => {
    if (store.getState().reading) return
    store.setState({ reading: true })
    try {
      const output = await send.output(id)
      store.setState({ read: { output, at: Date.now() }, unread: null })
    } catch (error) {
      store.setState({ unread: messageOf(error) })
    } finally {
      store.setState({ reading: false })
    }
  }

  /** Opens the output and reads it once, or closes it. */
  const toggle = async (): Promise<void> => {
    const open = !store.getState().open
    store.setState({ open })
    if (open) await refresh()
  }

  return Object.assign(store, { stop, refresh, toggle, dispose: disarm })
}
