import { createHash } from 'node:crypto'
import { isPastId } from '#shared/remote/history.ts'
import { KEY_LENGTH, keysIn, listNamed, roomFor, slicesOf, WINDOW_MOST, type ListData, type ListItem, type ListPatch, type ReportsMeta } from '#shared/remote/messaging.ts'

/** What a list holds now. Its source gives the same object for as long as nothing in it changed. */
export interface ListContent {
  /** Oldest first. */
  readonly items: readonly ListItem[]
  /** The first of them is the first there ever was. */
  readonly start: boolean
  /** Names the conversation, where another one can start under the same list. */
  readonly thread?: string
  readonly meta?: ReportsMeta
  readonly gone?: true
}

/** There is no such list, or not any more. */
export const GONE: ListContent = { items: [], start: true, gone: true }

/** An item with the key of its content, so the same words always have the same key. */
export function keyed<Content extends { id: string }>(content: Content): Content & ListItem {
  const key = createHash('sha256').update(JSON.stringify(content)).digest('hex').slice(0, KEY_LENGTH)
  return { key, ...content }
}

/** Frames on their way that the phone has not acknowledged, at most. */
const IN_FLIGHT = 8
/** Frames a second, at most. The relay ends a session that queues 64 or sends 100 a second, and a voice needs its part. */
const PER_SECOND = 30
/** How much of a long load goes in one patch, in bytes of its items. */
const PATCH_BYTES = 64 * 1024
/** Changes this close together go in one patch. */
const TOGETHER_MS = 400
const HOLD_MS = 10_000
const FOLLOW_MOST = 1_024
/** Keep as many room details open as the integration can cache without rereading the journal. */
export const ROOM_FOLLOWS = 4
/** And as many of Companion's earlier conversations as `PhoneHistory` keeps. */
export const PAST_FOLLOWS = 4
const NEWEST = { conferences: 300, conference: 100, reports: 300, chat: 100, report: 1, launch: 1, usage: 1, actions: 100, routines: 100, history: 300, activity: 100 }

export interface ListsOptions {
  /** The lease the frames go under. */
  lease: string
  /** Everything here ends with it. */
  signal: AbortSignal
  send: (data: ListData) => void
  /** Undefined while the list is still being read: `changed` is called when it is there. */
  read: (list: string) => ListContent | undefined
  /** Milliseconds that never go back. */
  now?: () => number
  /** Runs something later. Returns how to call it off. */
  later?: (ms: number, run: () => void) => () => void
}

interface Follow {
  readonly list: string
  readonly open: number
  /** At least this many of the newest items. */
  readonly limit: number
  /** What the phone said it has, oldest first. How far back that goes is how far the first window does. */
  readonly have: readonly string[]
  /** The keys the phone has, of all that this list may still ask it to keep. */
  has: ReadonlySet<string>
  /** The ids the last window was to end up with, and whether that was all there is. Null before the first. */
  reach: { ids: ReadonlySet<string>; all: boolean } | null
  /** What the last patch said. Null until the open is answered. */
  last: { keys: readonly string[]; start: boolean; thread?: string; meta?: string; gone?: true } | null
  /** Older items of the window are still to go. */
  more: boolean
  /** The list may have changed since it was last looked at. */
  stale: boolean
  /** No patch goes before this. */
  next: number
}

/**
 * The lists one session of the phone follows. It knows what the phone has, and sends what is missing in patches that
 * are each complete by themselves, the newest items first, no faster than the relay takes them.
 */
export class RemoteLists {
  readonly #options: ListsOptions
  readonly #now: () => number
  /** In the order of their turns: whoever sent last comes last. */
  readonly #follows = new Map<string, Follow>()
  readonly #holds = new Map<string, number>()
  readonly #timers = new Set<() => void>()
  /** What is left of the patch that is going out. The next one is made when it is gone, from what there is then. */
  #parts: Omit<ListData, 'n'>[] = []
  #sent = 0
  #acknowledged = 0
  /** When each of the last frames went out, as many as may go in a second. */
  #times: number[] = []
  #wake: { at: number; cancel: () => void } | null = null
  #isOver = false

  constructor(options: ListsOptions) {
    this.#options = options
    this.#now = options.now ?? (() => performance.now())
    options.signal.addEventListener('abort', () => this.#end(), { once: true })
    if (options.signal.aborted) this.#end()
  }

  /** Follows a list, from the start again when it was followed already. An open the phone has since replaced is not answered. */
  open({ list, open, have, limit }: { list: string; open: number; have: string; limit?: number }): void {
    const name = listNamed(list)
    if (this.#isOver || !name || open <= (this.#follows.get(list)?.open ?? 0)) return
    this.#forget(list)
    if (name.kind === 'conference') this.#makeRoom('conference/', ROOM_FOLLOWS)
    if (name.kind === 'chat' && isPastId(name.id)) this.#makeRoom('chat/past-', PAST_FOLLOWS)
    if (this.#follows.size >= FOLLOW_MOST) this.#forget(this.#follows.keys().next().value!)
    const keys = keysIn(have)
    this.#follows.set(list, { list, open, limit: limit ?? NEWEST[name.kind], have: keys, has: new Set(keys), reach: null, last: null, more: false, stale: true, next: 0 })
    this.#pump()
  }

  close(list: string): void {
    this.#forget(list)
    this.#pump()
  }

  /** Every frame up to this number has arrived. */
  ack(n: number): void {
    this.#acknowledged = Math.max(this.#acknowledged, Math.min(n, this.#sent))
    this.#pump()
  }

  /** What the lists hold may have changed. */
  changed(): void {
    for (const follow of this.#follows.values()) follow.stale = true
    this.#pump()
  }

  /**
   * Keeps a list back until it is released, so that the answer to a message leaves before the list that shows the
   * message. A release that never comes does not keep it for good.
   */
  hold(list: string): () => void {
    if (this.#isOver) return () => {}
    let isHeld = true
    const release = () => {
      if (!isHeld) return
      isHeld = false
      cancel()
      const others = (this.#holds.get(list) ?? 1) - 1
      if (others) this.#holds.set(list, others)
      else this.#holds.delete(list)
      this.#pump()
    }
    const cancel = this.#later(HOLD_MS, release)
    this.#holds.set(list, (this.#holds.get(list) ?? 0) + 1)
    return release
  }

  /** Of the lists with such names only so many are followed at once: the oldest makes room for one more. */
  #makeRoom(prefix: string, most: number): void {
    const open = [...this.#follows.keys()].filter((list) => list.startsWith(prefix))
    if (open.length >= most) this.#forget(open[0]!)
  }

  #forget(list: string): void {
    if (this.#follows.delete(list)) this.#parts = this.#parts.filter((part) => part.list !== list)
  }

  #end(): void {
    this.#isOver = true
    this.#follows.clear()
    this.#holds.clear()
    this.#parts = []
    for (const cancel of this.#timers) cancel()
    this.#timers.clear()
  }

  #later(ms: number, run: () => void): () => void {
    const later = this.#options.later ?? laterOn
    const cancel = later(ms, () => {
      this.#timers.delete(cancel)
      run()
    })
    this.#timers.add(cancel)
    return () => {
      this.#timers.delete(cancel)
      cancel()
    }
  }

  #wakeAt(at: number): void {
    if (this.#wake && this.#wake.at <= at) return
    this.#wake?.cancel()
    const cancel = this.#later(Math.max(0, at - this.#now()), () => {
      this.#wake = null
      this.#pump()
    })
    this.#wake = { at, cancel }
  }

  /** Sends all that may go now. */
  #pump(): void {
    while (!this.#isOver && this.#sent - this.#acknowledged < IN_FLIGHT) {
      const now = this.#now()
      const slot = this.#times.length < PER_SECOND ? now : this.#times[0]! + 1_000
      if (!this.#parts.length && !this.#hasNews()) return
      if (slot > now) return this.#wakeAt(slot)
      if (!this.#parts.length && !this.#makePatch(now)) return
      this.#times.push(now)
      if (this.#times.length > PER_SECOND) this.#times.shift()
      const { list, open, part, parts, data } = this.#parts.shift()!
      try {
        this.#options.send({ list, open, n: ++this.#sent, part, parts, data })
      } catch {
        // The connection is gone, and so is the count both sides keep. The phone starts over in its next session.
        return this.#end()
      }
    }
  }

  #hasNews(): boolean {
    for (const { list, stale, more } of this.#follows.values()) if ((stale || more) && !this.#holds.has(list)) return true
    return false
  }

  /** Makes the patch of the list whose turn it is. False when none has anything to say now. */
  #makePatch(now: number): boolean {
    for (const follow of this.#turns()) {
      if (!(follow.stale || follow.more) || this.#holds.has(follow.list)) continue
      if (follow.next > now) {
        this.#wakeAt(follow.next)
        continue
      }
      follow.stale = false
      const content = this.#options.read(follow.list)
      const patch = content && patchFor(follow, content)
      if (!patch) continue
      const { list, open } = follow
      follow.next = follow.more ? now : now + TOGETHER_MS
      this.#follows.delete(list)
      this.#follows.set(list, follow)
      const slices = slicesOf(JSON.stringify(patch), roomFor(this.#options.lease, list))
      this.#parts = slices.map((data, part) => ({ list, open, part, parts: slices.length, data }))
      return true
    }
    return false
  }

  /** A list that was just opened goes first, since someone may be looking at it. The others take turns. */
  #turns(): Follow[] {
    const follows = [...this.#follows.values()]
    const waiting = follows.filter(({ last }) => !last).sort((a, b) => b.open - a.open)
    return [...waiting, ...follows.filter(({ last }) => last)]
  }
}

function laterOn(ms: number, run: () => void): () => void {
  const timer = setTimeout(run, ms)
  timer.unref()
  return () => clearTimeout(timer)
}

/** Brings the phone's copy closer to what the list holds. Null when nothing is left to say. */
function patchFor(follow: Follow, { items, ...content }: ListContent): ListPatch | null {
  const { last, has } = follow
  if (content.gone) {
    follow.more = false
    if (last?.gone) return null
    // The phone keeps its copy, so `has` stays true for when the list comes back.
    follow.last = { keys: [], start: true, gone: true }
    return { keep: 0, order: '', items: [], start: true, gone: true }
  }

  const from = windowStart(follow, items)
  const missing: ListItem[] = []
  let bytes = 0
  let at = items.length
  // From the newest back, as far as one patch goes.
  for (; at > from; at--) {
    const item = items[at - 1]!
    if (has.has(item.key)) continue
    const size = Buffer.byteLength(JSON.stringify(item))
    if (missing.length && bytes + size > PATCH_BYTES) break
    bytes += size
    missing.push(item)
  }
  follow.more = at > from
  follow.reach = { ids: new Set(items.slice(from).map(({ id }) => id)), all: from === 0 }

  const keys = items.slice(at).map(({ key }) => key)
  const start = content.start && at === 0
  const { thread } = content
  const meta = content.meta && JSON.stringify(content.meta)
  const before = last?.keys ?? []
  let keep = 0
  while (keep < before.length && before[keep] === keys[keep]) keep++
  const isSame = last && !last.gone && keep === keys.length && keep === before.length && start === last.start && thread === last.thread && meta === last.meta
  if (isSame) return null

  const older = items.slice(0, at).flatMap(({ key }) => (has.has(key) ? [key] : []))
  follow.has = new Set([...older, ...keys])
  follow.last = { keys, start, thread, meta }
  return {
    keep,
    order: keys.slice(keep).join(''),
    items: missing.reverse(),
    start,
    ...(thread === undefined ? {} : { thread }),
    ...(content.meta && meta !== last?.meta ? { meta: content.meta } : {}),
  }
}

/** Where the window begins: at the oldest item the phone has, or further back to hold the newest it asked for. */
function windowStart({ limit, have, reach }: Follow, items: readonly ListItem[]): number {
  const newest = items.length - limit
  const oldest = !reach ? heldFrom(items, have) : reach.all ? 0 : items.findIndex(({ id }) => reach.ids.has(id))
  return Math.max(0, items.length - WINDOW_MOST, oldest < 0 ? newest : Math.min(newest, oldest))
}

/**
 * Where the phone's oldest item stands. A key the Mac does not know, from before the first one it does, is most likely
 * an item that changed while the phone was away, so the window reaches back by as many.
 */
function heldFrom(items: readonly ListItem[], have: readonly string[]): number {
  const places = new Map(items.map(({ key }, index) => [key, index]))
  const known = have.findIndex((key) => places.has(key))
  return Math.max(0, known < 0 ? items.length - have.length : places.get(have[known]!)! - known)
}
