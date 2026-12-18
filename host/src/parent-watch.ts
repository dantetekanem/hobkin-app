import { fstatSync } from 'node:fs'
import type { Readable } from 'node:stream'

/** Whether a process is still there. Signal 0 checks without sending anything. */
export function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    // EPERM: it is there, but another user owns it.
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

function isPipeStdin(): boolean {
  if (process.stdin.isTTY) return false
  try {
    const stat = fstatSync(0)
    return stat.isFIFO() || stat.isSocket()
  } catch {
    return false
  }
}

export interface WatchParentOptions {
  alive?: (pid: number) => boolean
  every?: number
  /** Dedicated parent-owned pipe whose EOF signals parent exit without polling. Pass `null` to force polling. */
  stdin?: Readable | null
}

/**
 * Tells `gone` once the process that started this host has gone.
 * When connected to the parent through a pipe (as the Tauri shell starts the host), EOF on that pipe fires
 * immediately without a polling timer; otherwise it polls `alive(pid)` every `every` milliseconds.
 * A shell killed without stopping its host, as `tauri dev` does when it rebuilds the app, would otherwise leave the
 * host running on the home and the port, and the next shell would find it there and keep it.
 */
export function watchParent(pid: number, gone: () => void, options: WatchParentOptions = {}): () => void {
  const { alive = processAlive, every = 2000 } = options
  let stopped = false
  let timer: ReturnType<typeof setInterval> | null = null
  let watched: Readable | null = null

  const cleanup = () => {
    if (timer) {
      clearInterval(timer)
      timer = null
    }
    if (watched) {
      watched.off('end', onPipeEnd)
      watched.off('close', onPipeEnd)
      watched = null
    }
  }

  const fire = () => {
    if (stopped) return
    stopped = true
    cleanup()
    gone()
  }

  const startPolling = () => {
    if (stopped || timer) return
    timer = setInterval(() => {
      if (alive(pid)) return
      fire()
    }, every)
    // The watch alone never keeps the host running.
    timer.unref()
  }

  const dedicatedPipe = options.stdin !== undefined ? options.stdin !== null : process.env.HOBKIN_WORK_START_PIPE === '1'
  const onPipeEnd = () => {
    if (stopped) return
    cleanup()
    if (dedicatedPipe || !alive(pid)) {
      fire()
    } else {
      startPolling()
    }
  }

  const pipe: Readable | null =
    options.stdin !== undefined
      ? options.stdin
      : options.alive === undefined && process.ppid === pid && isPipeStdin()
        ? process.stdin
        : null

  if (pipe) {
    if (pipe.readableEnded || pipe.destroyed) {
      if (dedicatedPipe || !alive(pid)) queueMicrotask(fire)
      else startPolling()
    } else {
      watched = pipe
      pipe.once('end', onPipeEnd)
      pipe.once('close', onPipeEnd)
      pipe.resume()
      if ('unref' in pipe && typeof (pipe as { unref?: unknown }).unref === 'function') {
        (pipe as { unref: () => void }).unref()
      }
    }
  } else {
    startPolling()
  }

  return () => {
    stopped = true
    cleanup()
  }
}
