import assert from 'node:assert/strict'
import { keysIn, WINDOW_MOST, type ListData, type ListItem, type ListPatch } from '#shared/remote/messaging.ts'

/** What the phone keeps of one list. `older` is what it has from before the window. */
interface Kept {
  open: number
  older: string[]
  window: string[]
  /** The last patch's window for this open, which `keep` counts in. */
  sent: string[]
  items: Map<string, ListItem>
  start: boolean
  thread?: string
  meta?: ListPatch['meta']
  gone: boolean
  parts: string[]
  answers: number
}

/**
 * The phone's half of the lists (`_specs/102-remote-messaging`, "A followed list"), as the contract has it. It checks
 * every frame and patch it takes, so each test that feeds it also proves the wire is one a phone can follow.
 */
export class Phone {
  readonly lists = new Map<string, Kept>()
  readonly patches: { list: string; patch: ListPatch }[] = []
  private readonly now = new Map<string, number>()
  private opens = 0
  n = 0

  /** A new session: both sides count from the start, and what the phone keeps stays. */
  connected(): void {
    this.n = 0
    this.opens = 0
    this.now.clear()
    for (const kept of this.lists.values()) Object.assign(kept, { open: 0, sent: [], parts: [], answers: 0 })
  }

  /** The next `list_open` for this list, saying what the phone has of it. */
  open(list: string, limit?: number): { list: string; open: number; have: string; limit?: number } {
    const kept = this.lists.get(list)
    const have = kept ? [...kept.older, ...kept.window].slice(-WINDOW_MOST) : []
    this.now.set(list, ++this.opens)
    return { list, open: this.opens, have: have.join(''), ...(limit === undefined ? {} : { limit }) }
  }

  close(list: string): void {
    this.now.delete(list)
  }

  /** Takes a frame. The patch, when this was its last part. */
  take(frame: ListData): ListPatch | null {
    assert.equal(frame.n, ++this.n, 'list frames are counted one by one')
    if (this.now.get(frame.list) !== frame.open) return null
    let kept = this.lists.get(frame.list)
    if (!kept) this.lists.set(frame.list, (kept = { open: 0, older: [], window: [], sent: [], items: new Map(), start: false, gone: false, parts: [], answers: 0 }))
    if (kept.open !== frame.open) Object.assign(kept, { open: frame.open, sent: [], parts: [], answers: 0 })
    assert.equal(frame.part, kept.parts.length, 'the parts of a patch come one after another')
    kept.parts.push(frame.data)
    if (kept.parts.length < frame.parts) return null
    const patch = JSON.parse(kept.parts.join('')) as ListPatch
    kept.parts = []
    this.apply(kept, patch)
    kept.answers++
    this.patches.push({ list: frame.list, patch })
    return patch
  }

  private apply(kept: Kept, patch: ListPatch): void {
    if (patch.gone) {
      // The phone keeps its copy and says so.
      assert.deepEqual(patch, { keep: 0, order: '', items: [], start: true, gone: true })
      Object.assign(kept, { gone: true, sent: [] })
      return
    }
    assert.ok(patch.keep <= kept.sent.length, 'keep counts keys of the last patch')
    const window = [...kept.sent.slice(0, patch.keep), ...keysIn(patch.order)]
    assert.equal(new Set(window).size, window.length, 'no item is in the window twice')
    const had = new Set([...kept.older, ...kept.window])
    assert.deepEqual(patch.items.map(({ key }) => key).sort(), window.filter((key) => !had.has(key)).sort(), 'exactly the items the phone does not have')
    for (const item of patch.items) kept.items.set(item.key, item)

    const ids = new Set(window.map((key) => kept.items.get(key)!.id))
    const inWindow = new Set(window)
    const held = [...kept.older, ...kept.window]
    // What the phone keeps from before the window ends at its first own item the window has too.
    const met = held.findIndex((key) => inWindow.has(key) || ids.has(kept.items.get(key)!.id))
    const older = patch.start || (kept.thread !== undefined && patch.thread !== kept.thread) ? [] : met < 0 ? held : held.slice(0, met)
    Object.assign(kept, { older, window, sent: window, start: patch.start, gone: false, ...(patch.thread === undefined ? {} : { thread: patch.thread }), ...(patch.meta ? { meta: patch.meta } : {}) })
    for (const key of [...kept.items.keys()]) if (!inWindow.has(key) && !older.includes(key)) kept.items.delete(key)
  }

  /** What the phone shows of a list, oldest first. */
  shows<Item extends ListItem = ListItem>(list: string): Item[] {
    const kept = this.lists.get(list)
    return kept ? [...kept.older, ...kept.window].map((key) => kept.items.get(key) as Item) : []
  }

  /** How many patches answered the newest open of this list. */
  answers(list: string): number {
    const kept = this.lists.get(list)
    return kept && kept.open === this.now.get(list) ? kept.answers : 0
  }
}
