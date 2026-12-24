import assert from 'node:assert/strict'
import { test } from 'node:test'
import v from '#shared/test/remote-e2ee-vectors.json'
import { EpochCipher } from '#shared/remote/frames.ts'
import { FRAME_BYTES, type ChatItem, type ListData, type ListPatch } from '#shared/remote/messaging.ts'
import { GONE, keyed, RemoteLists, type ListContent } from '../src/remote/lists.ts'
import { Phone } from './remote-phone.ts'

const LEASE = '11111111-1111-4111-8111-111111111111'
const CHAT = 'chat/a1b2c3d4'

/** Time that passes when the test says so. */
class Clock {
  now = 1_000_000
  #timers: { at: number; run: () => void }[] = []
  later = (ms: number, run: () => void): (() => void) => {
    const timer = { at: this.now + ms, run }
    this.#timers.push(timer)
    return () => {
      this.#timers = this.#timers.filter((other) => other !== timer)
    }
  }
  get waiting(): number {
    return this.#timers.length
  }
  pass(ms: number): void {
    const end = this.now + ms
    for (;;) {
      const next = this.#timers.filter(({ at }) => at <= end).sort((a, b) => a.at - b.at)[0]
      if (!next) break
      this.#timers = this.#timers.filter((other) => other !== next)
      this.now = Math.max(this.now, next.at)
      next.run()
    }
    this.now = end
  }
}

/** The Mac's lists, the phone's copy, and the wire between them, which moves only when the test says so. */
class Rig {
  readonly clock = new Clock()
  /** What the Mac has. */
  readonly mac = new Map<string, ListContent | undefined>()
  readonly phone = new Phone()
  /** Sent and not arrived yet. */
  wire: ListData[] = []
  /** When each frame of the session went out. */
  readonly sentAt: number[] = []
  /** Frames sent and not acknowledged, at most, over the whole test. */
  mostInFlight = 0
  /** How often each list was asked for. */
  readonly reads = new Map<string, number>()
  #acked = 0
  #session = new AbortController()
  lists = this.#connect()

  #connect(): RemoteLists {
    const keys = { transcriptHash: hex(v.handshake.transcript_hash_hex), c2hKey: hex(v.handshake.c2h_key_hex), h2cKey: hex(v.handshake.h2c_key_hex), c2hNoncePrefix: hex(v.handshake.c2h_nonce_prefix_hex), h2cNoncePrefix: hex(v.handshake.h2c_nonce_prefix_hex) }
    const ids = { hostDeviceId: v.pairing.host_device_id, clientDeviceId: v.pairing.client_device_id, sessionId: v.handshake.session_id, epoch: 1, keys }
    const host = new EpochCipher({ ...ids, role: 'host' })
    const client = new EpochCipher({ ...ids, role: 'client' })
    return new RemoteLists({
      lease: LEASE,
      signal: this.#session.signal,
      now: () => this.clock.now,
      later: this.clock.later,
      read: (list) => {
        this.reads.set(list, (this.reads.get(list) ?? 0) + 1)
        return this.mac.has(list) ? this.mac.get(list) : GONE
      },
      send: (data) => {
        // Through the real cipher, which refuses what the relay would.
        const sealed = Buffer.from(host.sealControl({ type: 'list_data', lease_id: LEASE, ...data }))
        hex(ids.hostDeviceId.replaceAll('-', '')).copy(sealed, 2)
        const { plaintext } = client.open(sealed)
        assert.ok(plaintext.length < FRAME_BYTES)
        this.wire.push(JSON.parse(plaintext.toString()) as ListData)
        this.sentAt.push(this.clock.now)
        this.mostInFlight = Math.max(this.mostInFlight, data.n - this.#acked)
      },
    })
  }

  /** The connection drops, with whatever was on its way, and the phone comes back. */
  reconnect(): void {
    this.#session.abort()
    this.#session = new AbortController()
    this.wire = []
    this.#acked = 0
    this.phone.connected()
    this.lists = this.#connect()
  }

  end(): void {
    this.#session.abort()
  }

  open(list = CHAT, limit?: number): void {
    this.lists.open(this.phone.open(list, limit))
  }

  close(list = CHAT): void {
    this.phone.close(list)
    this.lists.close(list)
  }

  set(content: ListContent | undefined, list = CHAT): void {
    this.mac.set(list, content)
    this.lists.changed()
  }

  /** The next frames arrive, and are acknowledged. */
  deliver(frames = Infinity): void {
    for (; frames > 0 && this.wire.length; frames--) {
      const { n } = this.arrive()
      this.#acked = n
      this.lists.ack(n)
    }
  }

  /** The next frame arrives, and nobody tells the Mac. */
  arrive(): ListData {
    const frame = this.wire.shift()
    assert.ok(frame)
    this.phone.take(frame)
    return frame
  }

  /** Until nothing moves any more. */
  settle(): void {
    for (let quiet = 0; quiet < 2; ) {
      this.deliver()
      this.clock.pass(500)
      quiet = this.wire.length ? 0 : quiet + 1
    }
  }

  /** The patches since the last time this was asked. */
  patches(): ListPatch[] {
    return this.phone.patches.splice(0).map(({ patch }) => patch)
  }
}

const hex = (text: string): Buffer => Buffer.from(text, 'hex')

const message = (id: number | string, text = `Message ${id}`): ChatItem => keyed({ id: `m${id}`, role: 'assistant' as const, text })
const chat = (from: number, to: number, text?: (id: number) => string): ChatItem[] =>
  Array.from({ length: to - from }, (_, index) => message(from + index, text?.(from + index)))
const holding = (items: readonly ChatItem[], more: Partial<ListContent> = {}): ListContent => ({ items, start: true, ...more })

test('a chat opens with its newest messages whole, and a long one crosses in frames the relay takes', () => {
  const rig = new Rig()
  // 40 KB that take twice that inside a JSON string, with pairs of surrogates wherever a frame may end.
  const long = `He said "yes"\n\\ ${'😀é"\n\\\u0001'.repeat(5_000)}`
  const items = [...chat(0, 118), message(118, long), message(119)]
  rig.mac.set(CHAT, holding(items))
  rig.open()
  rig.settle()

  const shown = rig.phone.shows<ChatItem>(CHAT)
  assert.deepEqual(shown, items.slice(-100))
  assert.equal(shown.at(-2)?.text, long)
  assert.ok(rig.sentAt.length > 5, 'the long one took several frames')
  const last = rig.patches().at(-1)
  assert.equal(last?.start, false, 'there are older ones than the first of these')
  assert.equal(rig.phone.answers(CHAT) > 0, true)

  // Asking for more than there is brings all of it, and says that nothing came before.
  rig.open(CHAT, 1_000)
  rig.settle()
  assert.deepEqual(rig.phone.shows(CHAT), items)
  assert.equal(rig.patches().at(-1)?.start, true)
})

test('a phone that says what it has gets only the rest', () => {
  const rig = new Rig()
  const items = chat(0, 40)
  rig.mac.set(CHAT, holding(items))
  rig.open()
  rig.settle()
  rig.patches()

  // Nothing changed while it was away: one answer, so that it knows it is up to date, and no items.
  rig.reconnect()
  rig.open()
  rig.settle()
  assert.deepEqual(rig.patches(), [{ keep: 0, order: items.map(({ key }) => key).join(''), items: [], start: true }])
  assert.deepEqual(rig.phone.shows(CHAT), items)

  // Two new ones, and one that reads differently now.
  rig.reconnect()
  const changed = message(7, 'Said better')
  const now = [...items.slice(0, 7), changed, ...items.slice(8), ...chat(40, 42)]
  rig.mac.set(CHAT, holding(now))
  rig.open()
  rig.settle()
  const [patch, ...others] = rig.patches()
  assert.deepEqual(others, [])
  assert.deepEqual(patch?.items, [changed, ...now.slice(-2)])
  assert.deepEqual(rig.phone.shows(CHAT), now)

  // What it has reaches back further than it asks for, and its oldest one changed.
  rig.reconnect()
  const older = [message(0, 'The first one, corrected'), ...now.slice(1)]
  rig.mac.set(CHAT, holding(older))
  rig.open(CHAT, 5)
  rig.settle()
  assert.deepEqual(rig.patches().flatMap(({ items: sent }) => sent), [older[0]])
  assert.deepEqual(rig.phone.shows(CHAT), older)

  // Opened again in the same session it starts over in the same way. Only the newest open is answered.
  const first = rig.phone.open(CHAT)
  const second = rig.phone.open(CHAT)
  rig.lists.open(second)
  rig.lists.open(first)
  assert.deepEqual(rig.wire.map(({ open }) => open), [second.open])
  rig.settle()
  assert.deepEqual(rig.patches().map(({ keep, items: sent }) => [keep, sent.length]), [[0, 0]])
})

test('nothing more is sent of a list that was closed or opened again halfway through a patch', () => {
  const rig = new Rig()
  rig.mac.set(CHAT, holding([message(0, 'word '.repeat(60_000))]))
  rig.open()
  assert.equal(rig.wire.length, 8)
  assert.ok(rig.wire[0]!.parts > 16)
  rig.open()
  rig.deliver(8)
  assert.ok(rig.wire.length > 0 && rig.wire.every(({ open }) => open === 2), 'the first open is over')
  rig.close()
  const sent = rig.sentAt.length
  rig.settle()
  assert.equal(rig.sentAt.length, sent)
})

test('a change goes out by itself while the list is open, and not after', () => {
  const rig = new Rig()
  rig.mac.set(CHAT, holding(chat(0, 3)))
  rig.open()
  rig.settle()
  rig.patches()

  // The first one after a quiet spell goes at once, and only what is new crosses.
  const four = chat(0, 4)
  rig.set(holding(four))
  rig.deliver()
  assert.deepEqual(rig.patches(), [{ keep: 3, order: four[3]!.key, items: [four[3]], start: true }])

  // The next ones go together, 400 ms after it.
  rig.clock.pass(100)
  rig.set(holding(chat(0, 5)))
  rig.clock.pass(100)
  rig.set(holding(chat(0, 6)))
  rig.clock.pass(199)
  assert.equal(rig.wire.length, 0)
  rig.clock.pass(1)
  rig.deliver()
  assert.deepEqual(rig.patches().map(({ keep, items }) => [keep, items.map(({ id }) => id)]), [[4, ['m4', 'm5']]])
  assert.deepEqual(rig.phone.shows(CHAT), chat(0, 6))

  // Nothing is sent when nothing the phone shows changed.
  rig.settle()
  rig.lists.changed()
  rig.set(holding(chat(0, 6)))
  rig.settle()
  assert.equal(rig.sentAt.length, 3)

  // One that is taken away, and one that reads differently, under the id it had.
  const said = [...chat(0, 2), message(3, 'Said better'), ...chat(4, 6)]
  rig.set(holding(said))
  rig.settle()
  assert.deepEqual(rig.patches().map(({ keep, items }) => [keep, items]), [[2, [said[2]]]])
  assert.deepEqual(rig.phone.shows(CHAT), said)

  rig.close()
  rig.set(holding(chat(0, 9)))
  rig.settle()
  assert.deepEqual(rig.patches(), [])

  // Nor after the session ended, not even what was waiting for its moment.
  rig.open()
  rig.settle()
  rig.set(holding(chat(0, 10)))
  rig.set(holding(chat(0, 11)))
  rig.wire = []
  rig.end()
  assert.equal(rig.clock.waiting, 0)
  rig.set(holding(chat(0, 12)))
  rig.clock.pass(60_000)
  assert.deepEqual(rig.wire, [])
})

test('a long load keeps to eight frames unacknowledged and thirty a second, newest first', () => {
  const rig = new Rig()
  const items = chat(0, 300, (id) => `${id} ${'lorem ipsum '.repeat(700)}`)
  rig.mac.set(CHAT, holding(items))
  rig.open(CHAT, 300)

  // Without an answer from the phone it stops at eight, however long it waits.
  rig.clock.pass(10_000)
  assert.equal(rig.sentAt.length, 8)
  rig.arrive()
  rig.clock.pass(10_000)
  assert.equal(rig.sentAt.length, 8)

  // From here on the phone answers fast. The newest messages are there first, and older ones follow, without a hole.
  const seen: string[][] = []
  for (let steps = 0; rig.phone.shows(CHAT).length < 300; steps++) {
    assert.ok(steps < 10_000, 'the load ends')
    if (rig.wire.length) rig.deliver(1)
    else rig.clock.pass(5)
    const ids = rig.phone.shows(CHAT).map(({ id }) => id)
    if (ids.length && ids.length !== seen.at(-1)?.length) seen.push(ids)
  }
  for (const ids of seen) assert.deepEqual(ids, items.slice(-ids.length).map(({ id }) => id))
  assert.ok(seen[0]!.length < 10, 'the first patch is a small part')
  assert.ok(seen.length > 30, 'and so are the others')
  assert.deepEqual(rig.phone.shows(CHAT), items)
  assert.ok(rig.mostInFlight <= 8)

  // In no second did more than thirty go out, and the load used what it may.
  const most = Math.max(...rig.sentAt.map((from) => rig.sentAt.filter((at) => at >= from && at < from + 1_000).length))
  assert.equal(most, 30)
})

test('a message that arrives during a long load does not wait for the end of it', () => {
  const rig = new Rig()
  const items = chat(0, 200, () => 'word '.repeat(2_000))
  rig.mac.set(CHAT, holding(items))
  rig.open(CHAT, 200)
  rig.deliver(20)
  const before = rig.phone.shows(CHAT).length
  assert.ok(before > 0 && before < 200)
  rig.set(holding([...items, message('new')]))
  // What is on its way, and then the next patch.
  for (let steps = 0; rig.phone.shows(CHAT).at(-1)?.id !== 'mnew'; steps++) {
    assert.ok(steps < 40, 'it goes with the next patch')
    if (rig.wire.length) rig.deliver(1)
    else rig.clock.pass(100)
  }
  assert.ok(rig.phone.shows(CHAT).length < 200)
  rig.settle()
  assert.deepEqual(rig.phone.shows(CHAT), [...items, message('new')])
})

test('lists take turns, and one that was just opened goes first', () => {
  const rig = new Rig()
  for (const list of ['chat/main', CHAT]) rig.mac.set(list, holding(chat(0, 100, () => 'word '.repeat(2_000))))
  rig.mac.set('launch', holding([message('launch')]))
  rig.open('chat/main')
  rig.open(CHAT)
  rig.deliver(12)
  assert.ok(rig.phone.shows('chat/main').length > 0 && rig.phone.shows(CHAT).length > 0)
  rig.open('launch')
  for (let steps = 0; !rig.phone.answers('launch'); steps++) {
    assert.ok(steps < 40, 'it does not wait for the others')
    if (rig.wire.length) rig.deliver(1)
    else rig.clock.pass(20)
  }
  assert.ok(rig.phone.shows('chat/main').length < 100 && rig.phone.shows(CHAT).length < 100)
  rig.settle()
  assert.equal(rig.phone.shows('chat/main').length + rig.phone.shows(CHAT).length, 200)
})

test('a list that is not there says so and is followed all the same, and an open waits for one still being read', () => {
  const rig = new Rig()
  rig.mac.set(CHAT, holding(chat(0, 3)))
  rig.open()
  rig.settle()
  rig.patches()
  rig.mac.delete(CHAT)
  rig.lists.changed()
  rig.lists.changed()
  rig.settle()
  assert.deepEqual(rig.patches(), [{ keep: 0, order: '', items: [], start: true, gone: true }])
  assert.deepEqual(rig.phone.shows(CHAT), chat(0, 3), 'the phone keeps its copy')

  // It is back, and the phone still has most of it.
  rig.set(holding(chat(0, 4)))
  rig.settle()
  assert.deepEqual(rig.patches().map(({ keep, items }) => [keep, items.length]), [[0, 1]])
  assert.deepEqual(rig.phone.shows(CHAT), chat(0, 4))

  // Still being read is neither empty nor gone. An empty one is an answer.
  rig.mac.set('chat/main', undefined)
  rig.open('chat/main')
  rig.settle()
  assert.deepEqual(rig.patches(), [])
  rig.set(holding([]), 'chat/main')
  rig.settle()
  assert.deepEqual(rig.patches(), [{ keep: 0, order: '', items: [], start: true }])
})

test('the name of the conversation goes with each patch, and what the list says about itself when it changed', () => {
  const rig = new Rig()
  const meta = (unread: number) => ({ total: 2, unread, categories: [{ id: 'daily', label: 'Daily' }] })
  rig.mac.set('reports', holding(chat(0, 2), { meta: meta(2) }))
  rig.open('reports')
  rig.settle()
  rig.set(holding([message(0), message(1, 'Read')], { meta: meta(1) }), 'reports')
  rig.settle()
  rig.set(holding([message(0), message(1, 'Read again')], { meta: meta(1) }), 'reports')
  rig.settle()
  rig.set(holding([message(0), message(1, 'Read again')], { meta: meta(0) }), 'reports')
  rig.settle()
  assert.deepEqual(rig.patches().map(({ keep, items, meta: said }) => [keep, items.length, said?.unread]), [[0, 2, 2], [1, 1, 1], [1, 1, undefined], [2, 0, 0]])
  assert.equal(rig.phone.lists.get('reports')?.meta?.unread, 0)
  rig.close('reports')

  rig.mac.set('chat/main', holding(chat(0, 5), { start: false, thread: 'one' }))
  rig.open('chat/main')
  rig.settle()
  rig.set(holding(chat(0, 6), { start: false, thread: 'one' }), 'chat/main')
  rig.settle()
  rig.set(holding(chat(90, 91), { thread: 'two' }), 'chat/main')
  rig.settle()
  assert.deepEqual(rig.patches().map(({ thread, start, items }) => [thread, start, items.length]), [['one', false, 5], ['one', false, 1], ['two', true, 1]])
  assert.deepEqual(rig.phone.shows('chat/main'), chat(90, 91))

  // A chat that is started over before anything was said in it is another one all the same.
  rig.set(holding([], { thread: 'three' }), 'chat/main')
  rig.settle()
  rig.set(holding([], { thread: 'four' }), 'chat/main')
  rig.settle()
  assert.deepEqual(rig.patches().map(({ thread, items }) => [thread, items.length]), [['three', 0], ['four', 0]])
})

test('a chat that is held waits for its release, at most ten seconds', () => {
  const rig = new Rig()
  rig.mac.set(CHAT, holding(chat(0, 1)))
  rig.mac.set('chat/main', holding(chat(0, 1)))
  rig.open()
  rig.open('chat/main')
  rig.settle()
  rig.patches()
  const release = rig.lists.hold(CHAT)
  rig.set(holding(chat(0, 2)))
  rig.set(holding(chat(0, 2)), 'chat/main')
  rig.settle()
  assert.equal(rig.phone.shows(CHAT).length, 1)
  assert.equal(rig.phone.shows('chat/main').length, 2, 'the others go on')
  release()
  release()
  rig.deliver()
  assert.equal(rig.phone.shows(CHAT).length, 2)

  // Two messages in a row: the first answer does not let go of the second.
  const first = rig.lists.hold(CHAT)
  rig.lists.hold(CHAT)
  rig.set(holding(chat(0, 3)))
  first()
  rig.clock.pass(9_999)
  rig.deliver()
  assert.equal(rig.phone.shows(CHAT).length, 2)
  rig.clock.pass(1)
  rig.deliver()
  assert.equal(rig.phone.shows(CHAT).length, 3)
})

test('a connection that fails under a frame ends the lists and nothing else', () => {
  const session = new AbortController()
  let sends = 0
  const lists = new RemoteLists({
    lease: LEASE,
    signal: session.signal,
    read: () => holding(chat(0, 3)),
    send: () => {
      sends++
      throw Error('Relay unavailable')
    },
  })
  lists.open({ list: CHAT, open: 1, have: '' })
  lists.changed()
  lists.open({ list: 'launch', open: 2, have: '' })
  assert.equal(sends, 1)
})

test('a list nobody changed is not read while another one loads', () => {
  const rig = new Rig()
  rig.mac.set(CHAT, holding(chat(0, 60, () => 'word '.repeat(2_000))))
  rig.mac.set('chat/main', holding(chat(0, 1)))
  rig.open('chat/main')
  rig.settle()
  rig.open()
  rig.settle()
  assert.ok((rig.reads.get(CHAT) ?? 0) > 5)
  assert.equal(rig.reads.get('chat/main'), 1)
  const reads = rig.reads.get(CHAT)
  for (let n = 1; n <= rig.sentAt.length; n++) rig.lists.ack(n)
  assert.equal(rig.reads.get(CHAT), reads)
})

test('whatever changes, drops and is opened again, the phone ends up with what the Mac has and never goes back', () => {
  for (let seed = 1; seed <= 25; seed++) {
    let state = seed * 2_654_435_761
    const random = (below: number) => {
      state = (Math.imul(state ^ (state >>> 15), 2_246_822_519) + 0x9e3779b9) | 0
      return ((state ^ (state >>> 13)) >>> 0) % below
    }
    const rig = new Rig()
    /** Every state an item had, by its key, with the number of the change that made it. */
    const made = new Map<string, number>()
    let changes = 0
    let next = 0
    let items: ChatItem[] = []
    let dropped = 0
    const add = (item: ChatItem) => {
      made.set(item.key, ++changes)
      return item
    }
    const publish = () => rig.set({ items, start: dropped === 0 })
    /** The newest state of each item the phone has shown. */
    const shown = new Map<string, number>()
    const look = () => {
      for (const { id, key } of rig.phone.shows(CHAT)) {
        const version = made.get(key)
        assert.ok(version, 'the phone shows only what the Mac had')
        assert.ok(version >= (shown.get(id) ?? 0), 'and never an older copy than before')
        shown.set(id, version)
      }
    }
    rig.mac.set(CHAT, { items, start: true })
    rig.open(CHAT, 1 + random(40))
    for (let step = 0; step < 200; step++) {
      const what = random(20)
      if (what < 6) items = [...items, add(message(next++, `v${changes} ${'x'.repeat(random(10) ? random(300) : random(40_000))}`))]
      else if (what < 9 && items.length) {
        const at = random(items.length)
        items = items.with(at, add({ ...message(items[at]!.id.slice(1), `v${changes} changed`) }))
      } else if (what === 9 && items.length) {
        items = items.slice(1)
        dropped++
      } else if (what === 10 && items.length > 2) items = items.toSpliced(random(items.length), 1)
      else if (what === 11) {
        rig.reconnect()
        rig.open(CHAT, 1 + random(40))
      } else if (what === 12) rig.open(CHAT, 1 + random(40))
      else if (what < 17) rig.deliver(1 + random(6))
      else rig.clock.pass(random(700))
      if (what < 11) publish()
      look()
    }
    rig.settle()
    look()
    const copy = rig.phone.shows(CHAT)
    const { window, older } = rig.phone.lists.get(CHAT)!
    assert.deepEqual(copy.slice(older.length), items.slice(items.length - window.length), `seed ${seed}`)
    if (window.length < items.length) assert.ok(older.length + window.length > 0)
    else if (dropped === 0) assert.equal(older.length, 0)
  }
})
