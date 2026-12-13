import { createInterface } from 'node:readline'
import type { Readable } from 'node:stream'
import type { Questions } from './questions.ts'
import type { WorkStartTarget } from './work-control.ts'

interface Window {
  send(data: string, callback: (error?: Error) => void): void
  once(event: 'close', listener: () => void): unknown
  off(event: 'close', listener: () => void): unknown
}

/** The host token also belongs to the CLI. Only the parent app can write to this pipe. */
export function workStartSheet(questions: Questions, window: () => Window | null, parent: Readable) {
  const pipe = createInterface({ input: parent, terminal: false })
  const closed = new AbortController()
  let pending: { socket: Window; cancel: () => void } | undefined
  const close = () => {
    closed.abort()
    pipe.close()
  }
  pipe.once('error', close)
  pipe.once('close', () => closed.abort())
  pipe.on('line', line => {
    if (!pending || closed.signal.aborted) return
    if (window() !== pending.socket) return pending.cancel()
    const [op, id, revision, extra] = line.split(':')
    if (op === 'start' && id && revision && extra === undefined) questions.approveWorkStart(id, revision)
  })

  return {
    close,
    windowChanged() {
      if (pending && window() !== pending.socket) pending.cancel()
    },
    async confirm(target: WorkStartTarget, signal: AbortSignal): Promise<boolean> {
      const socket = window()
      if (!socket || pending || closed.signal.aborted) throw Error('No single Hobkin window available.')
      const disconnected = new AbortController()
      const cancel = () => disconnected.abort()
      pending = { socket, cancel }
      socket.once('close', cancel)
      const lifetime = AbortSignal.any([signal, closed.signal, disconnected.signal])
      try {
        const answer = await questions.askWorkStart(
          'Start this task now?',
          `“${target.title}” in ${target.project}.\nThis may start an extra worker.`,
          question => {
            try { socket.send(JSON.stringify({ type: 'ask', question }), error => { if (error) cancel() }) }
            catch { cancel() }
          }, lifetime)
        if (answer === undefined) throw Error('Work question unavailable.')
        return answer === 'start' && !lifetime.aborted && window() === socket
      } finally {
        socket.off('close', cancel)
        pending = undefined
      }
    },
  }
}
