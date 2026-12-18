import { readMemory, readMemoryList, type MemoryForget, type MemoryForgot, type MemoryList, type MemoryNowChange, type MemoryNowChanged, type MemorySave, type MemorySaved, type MemoryUndone } from '#shared/protocol/memory.ts'
import type { HostHandlers } from './commands.ts'

/**
 * What hobkin remembers for every agent it runs (057-shared-memory), on its way from hobkin's runtime to the window's
 * Memory page and the page's changes back. hobkin's runtime keeps the memories and every rule about them, and makes
 * each change it gets from here the user's own, from the window. The host reads its answers without trust and checks a
 * change against the version the page read. A refusal is an answer in plain words, so the page keeps the user's draft
 * and says why; a runtime that throws (a disk error) fails the command with its error. Nothing a memory says is logged.
 */

/** The runtime's functions for the window. Each answers in the contract's shape, read without trust; a refusal is such an answer. */
export interface MemoryOperations {
  /** `{ memories, now, nowVersion, unreadable }`. */
  list(): Promise<unknown> | unknown
  /** One memory by exact name, or null/undefined when absent. Optional; falls back to `list()`. */
  readOne?(name: string): Promise<unknown> | unknown
  /** Current fingerprint of the right-now list, or undefined when unavailable. Optional; falls back to `list()`. */
  nowVersion?(): Promise<unknown> | unknown
  /** `{ saved: true, memory, change }` or `{ saved: false, message }`. */
  save(memory: MemorySave): Promise<unknown> | unknown
  /** `{ forgot: true, change }` or `{ forgot: false, message }`. */
  forget(forget: MemoryForget): Promise<unknown> | unknown
  /** `{ ok: true }` or `{ ok: false, reason }`. */
  undo(change: string): Promise<unknown> | unknown
  /** `{ ok: true, now, nowVersion }` or `{ ok: false, reason }`. */
  changeNow(change: MemoryNowChange): Promise<unknown> | unknown
}

type MemoryWindowModule = typeof import('hobkin/src/cli/memory-window.mjs') & {
  memoryReadOne?: (root: string, name: string) => unknown
  memoryNowVersion?: (root: string) => unknown
}

let cachedMemoryWindow: Promise<MemoryWindowModule> | null = null

function loadMemoryWindow(): Promise<MemoryWindowModule> {
  if (cachedMemoryWindow) return cachedMemoryWindow
  const pending: Promise<MemoryWindowModule> = (import('hobkin/src/cli/memory-window.mjs') as Promise<MemoryWindowModule>).then(
    (mod) => mod,
    (error: unknown) => {
      if (cachedMemoryWindow === pending) cachedMemoryWindow = null
      throw error
    },
  )
  cachedMemoryWindow = pending
  return pending
}

/**
 * hobkin's functions for the window's Memory page (its `memory-window.mjs`), on the home's data in `root`. They are
 * imported when a command asks: in a hobkin from before, which has no such file, the import throws, and the handlers
 * answer that this hobkin has no memory yet.
 */
export async function memoryOperationsAt(root: string): Promise<MemoryOperations> {
  const { memoryList, memorySave, memoryForget, memoryUndo, memoryNowChange, memoryReadOne, memoryNowVersion } = await loadMemoryWindow()
  return {
    list: () => memoryList(root),
    save: (memory) => memorySave(root, memory),
    forget: (forget) => memoryForget(root, forget),
    undo: (change) => memoryUndo(root, { change }),
    changeNow: (change) => memoryNowChange(root, change),
    ...(typeof memoryReadOne === 'function' ? { readOne: (name: string) => memoryReadOne(root, name) } : {}),
    ...(typeof memoryNowVersion === 'function' ? { nowVersion: () => memoryNowVersion(root) } : {}),
  }
}

export interface MemorySeat {
  /** The runtime's functions, or nothing from a runtime that has none. One that cannot load them throws. */
  operations: () => Promise<MemoryOperations | null | undefined> | MemoryOperations | null | undefined
}

const NOT_AVAILABLE = 'This hobkin has no memory yet. Restart the app to load it.'
const STALE_SAVE = 'This memory changed since you opened it, so your change was not saved. Your draft is kept: look at the memory as it is now, then save again.'
const GONE_SAVE = 'This memory was forgotten since you opened it, so your change was not saved. Your draft is kept: save it again with no name to add it back.'
const STALE_FORGET = 'This memory changed since you opened it, so hobkin did not forget it. Look at it as it is now first.'
const STALE_NOW = 'The Right now list changed since you opened it, so nothing changed. Your words are kept: look at the list as it is now, then try again.'
const UNSAID = {
  save: 'hobkin did not say it kept the memory. Your draft is kept: look at the list before you save again.',
  forget: 'hobkin did not say it forgot the memory, so it may still be there.',
  undo: 'hobkin did not say it took the change back, so the memory may be as it was.',
  now: 'hobkin did not say it changed the list, so it may be as it was.',
}
/** As long as a refusal the page shows may be, and as long as a change's id may be. */
const REASON_MAX = 300
const ID_MAX = 128

type Answer = Record<string, unknown>

const answerOf = (value: unknown): Answer => (typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Answer) : {})

/** The runtime's own words for a refusal, cut before a character that would be split in two, or nothing when it gave none. */
function wordsOf(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value.trim()) return undefined
  if (value.length <= REASON_MAX) return value
  return value.slice(0, /[\uD800-\uDBFF]/.test(value[REASON_MAX - 1]!) ? REASON_MAX - 1 : REASON_MAX)
}

/** The runtime's words when it answered no and gave some, or the host's own words for an answer it could not read. */
const refusalWords = (answeredNo: boolean, words: unknown, unsaid: string): string => (answeredNo && wordsOf(words)) || unsaid

const changeOf = (value: unknown): string | undefined => (typeof value === 'string' && value.length > 0 && value.length <= ID_MAX ? value : undefined)

/** Each command's refusal, in its own answer's shape. */
const notSaved = (message: string): MemorySaved => ({ saved: false, message })
const notForgotten = (message: string): MemoryForgot => ({ forgot: false, message })
const notDone = (reason: string) => ({ ok: false as const, reason })

function saved(answer: unknown): MemorySaved {
  const { saved: kept, memory, change, message } = answerOf(answer)
  const read = kept === true ? readMemory(memory) : undefined
  if (!read) return notSaved(refusalWords(kept === false, message, UNSAID.save))

  const id = changeOf(change)
  return id ? { saved: true, memory: read, change: id } : { saved: true, memory: read }
}

function forgot(answer: unknown): MemoryForgot {
  const { forgot: done, change, message } = answerOf(answer)
  const id = done === true ? changeOf(change) : undefined
  return id ? { forgot: true, change: id } : notForgotten(refusalWords(done === false, message, UNSAID.forget))
}

function undone(answer: unknown): MemoryUndone {
  const { ok, reason } = answerOf(answer)
  return ok === true ? { ok: true } : notDone(refusalWords(ok === false, reason, UNSAID.undo))
}

function nowChanged(answer: unknown): MemoryNowChanged {
  const { ok, reason, now, nowVersion, receipt } = answerOf(answer)
  if (ok !== true) return notDone(refusalWords(ok === false, reason, UNSAID.now))

  // The list after the change, read as memory.list reads it.
  const list = readMemoryList({ memories: [], now, nowVersion })
  return {
    ok: true,
    ...(list.now && { now: list.now }),
    ...(list.nowVersion && { nowVersion: list.nowVersion }),
    ...(typeof receipt === 'string' && /^now-[0-9a-f-]{36}$/.test(receipt) && { receipt }),
  }
}

export function memoryHandlers({ operations }: MemorySeat): Pick<HostHandlers, 'memory.list' | 'memory.save' | 'memory.forget' | 'memory.undo' | 'memory.now.change'> {
  /** Runs `work` with the runtime's functions, or answers through `refused` that this hobkin has no memory yet. */
  const withRuntime = async <Result>(refused: (words: string) => Result, work: (runtime: MemoryOperations) => Promise<Result>): Promise<Result> => {
    let runtime: MemoryOperations | null | undefined
    try {
      runtime = await operations()
    } catch {
      runtime = null
    }
    return runtime ? work(runtime) : refused(NOT_AVAILABLE)
  }

  const listOf = async (runtime: MemoryOperations): Promise<MemoryList> => readMemoryList(await runtime.list())

  /** Whether a memory read at `version` has moved on or gone since; null when the change may go. */
  const moved = async (runtime: MemoryOperations, name: string | undefined, version: string | undefined): Promise<'stale' | 'gone' | null> => {
    if (version === undefined || name === undefined) return null
    const now = runtime.readOne
      ? readMemory(await runtime.readOne(name))
      : (await listOf(runtime)).memories.find((memory) => memory.name === name)
    if (!now || now.name !== name) return 'gone'
    return now.version !== undefined && now.version !== version ? 'stale' : null
  }

  return {
    'memory.list': () => withRuntime((unavailable): MemoryList => ({ memories: [], unavailable }), listOf),
    'memory.save': (memory) =>
      withRuntime(notSaved, async (runtime) => {
        const why = await moved(runtime, memory.name, memory.version)
        if (why) return notSaved(why === 'gone' ? GONE_SAVE : STALE_SAVE)

        return saved(await runtime.save(memory))
      }),
    'memory.forget': (forget) =>
      withRuntime(notForgotten, async (runtime) => {
        // A memory already gone is the runtime's to answer for: the same click may have forgotten it a moment before.
        if ((await moved(runtime, forget.name, forget.version)) === 'stale') return notForgotten(STALE_FORGET)

        return forgot(await runtime.forget(forget))
      }),
    'memory.undo': ({ change }) => withRuntime<MemoryUndone>(notDone, async (runtime) => undone(await runtime.undo(change))),
    'memory.now.change': (change) =>
      withRuntime<MemoryNowChanged>(notDone, async (runtime) => {
        const nowVersion = runtime.nowVersion
          ? readMemoryList({ memories: [], nowVersion: await runtime.nowVersion() }).nowVersion
          : (await listOf(runtime)).nowVersion
        if (nowVersion !== undefined && change.version !== nowVersion) return notDone(STALE_NOW)

        return nowChanged(await runtime.changeNow(change))
      }),
  }
}
