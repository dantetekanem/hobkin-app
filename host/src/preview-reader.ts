import { Worker } from 'node:worker_threads'
import type { FileRead } from '#shared/protocol/files.ts'
import { readPreview } from './files.ts'
import { Unavailable } from './unavailable.ts'

export interface PreviewRequest { id: number; path: string; known?: string }
export type PreviewReply = { id: number; file: FileRead } | { id: number; message: string; unavailable: boolean }

/**
 * One lazy reader per host. The several awaits between resolving a path and closing its descriptor
 * run on their own event loop, not interleaved with agent startup and snapshots. Admission, hooks and
 * the final response still use the ordinary authenticated command socket. No other listener or token.
 */
export class PreviewReader {
  private worker?: Worker
  private next = 0
  private closed = false
  private fallback = false
  private readonly pending = new Map<number, PromiseWithResolvers<FileRead>>()

  read(path: string, known?: string): Promise<FileRead> {
    if (this.closed) return Promise.reject(new Unavailable('The file viewer is closing.'))
    const id = ++this.next
    const request = Promise.withResolvers<FileRead>()
    this.pending.set(id, request)
    if (this.fallback) {
      // The original async reader still works after a worker failure. Shutdown owns its waiters too.
      void readPreview(path, known).then(request.resolve, request.reject).finally(() => this.pending.delete(id))
      return request.promise
    }
    try {
      this.worker ??= this.start()
      this.worker.postMessage({ id, path, known } satisfies PreviewRequest)
    } catch {
      this.failed()
    }
    return request.promise
  }

  private start(): Worker {
    const worker = new Worker(new URL('./preview-worker.ts', import.meta.url))
    worker.on('message', (reply: PreviewReply) => {
      const request = this.pending.get(reply.id)
      if (!request) return
      this.pending.delete(reply.id)
      if ('file' in reply) request.resolve(reply.file)
      else request.reject(reply.unavailable ? new Unavailable(reply.message) : new Error(reply.message))
    })
    worker.on('error', () => this.failed())
    worker.on('exit', () => this.failed())
    return worker
  }

  private failed(): void {
    if (this.closed || this.fallback) return
    this.fallback = true
    this.stop('The file reader stopped. Open the file again.')
  }

  private stop(reason: string): void {
    for (const request of this.pending.values()) request.reject(new Unavailable(reason))
    this.pending.clear()
    void this.worker?.terminate()
    this.worker = undefined
  }

  close(): void {
    this.closed = true
    this.stop('The file viewer is closing.')
  }
}
