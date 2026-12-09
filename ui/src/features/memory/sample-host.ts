import { MEMORY_NOW_MAX, type MemoryEntry, type MemoryForget, type MemoryList, type MemoryNowChange, type MemorySave, type MemoryUndo } from '#shared/protocol/memory.ts'
import { todayOf } from './groups.ts'
import type { MemoryCommand } from './store.ts'

/**
 * The sample's own host, with no hobkin running (`057-shared-memory`): it answers the five memory commands on a copy of
 * the sample kept in memory, by the rules the user would meet (a version that moved on, a secret, a full Right now list),
 * so the page can be tried for real. Nothing leaves the window, and a reload starts the sample again.
 */

/** What looks like a secret, as hobkin refuses it: a password, a key or a token, or a long run of digits. */
const SECRET = /\b(password|passcode|api key|secret key|token)\b|\b\d{12,19}\b/i

/** One change the sample made, so `memory.undo` can take it back. A null side is a memory that was not there. */
interface Change {
  name: string
  before: MemoryEntry | null
  after: MemoryEntry | null
}

/** A memory's name made from its description, as the runtime makes one when none is given. */
function slugOf(words: string): string {
  const slug = words
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/, '')
  return slug || 'memory'
}

export function createSampleHost(start: MemoryList, now: () => number = Date.now) {
  let memories: MemoryEntry[] = [...start.memories]
  let lines: string[] = [...(start.now ?? [])]
  let nowVersion = start.nowVersion ?? 'sample-now'
  let serial = 0
  const changes = new Map<string, Change>()

  const byTheUser = () => ({ at: new Date(now()).toISOString(), by: { kind: 'user' as const } })
  const nextVersion = () => `sample-v${++serial}`
  const named = (name: string) => memories.find((memory) => memory.name === name)
  const withPast = (memory: MemoryEntry): MemoryEntry => ({ ...memory, past: memory.until !== undefined && memory.until < todayOf(new Date(now())) })

  const record = (change: Change) => {
    const id = `sample-change-${++serial}`
    changes.set(id, change)
    return id
  }

  /** A change to the memory of that name, as long as nobody changed it since the page read it. */
  function change(args: MemorySave, fields: Partial<MemoryEntry>) {
    const before = args.name ? named(args.name) : undefined
    if (!before) return { saved: false, message: 'That memory is not here any more.' }
    if (before.version !== args.version) return { saved: false, message: 'It changed while you were editing it. Your words are kept here: cancel to see it as it is now.' }

    // A save by the user is a keep, so a memory nobody had kept is kept now.
    const { until: _until, unconfirmed: _unkept, ...unchanged } = before
    const after = withPast({ ...unchanged, ...fields, changed: byTheUser(), version: nextVersion() })
    memories = memories.map((memory) => (memory === before ? after : memory))
    return { saved: true, memory: after, change: record({ name: after.name, before, after }) }
  }

  /** A new memory, named from its description unless a name was asked for. */
  function add(args: MemorySave, fields: Partial<MemoryEntry>) {
    if (args.name && named(args.name)) return { saved: false, message: `The name ${args.name} is in use. Change that memory instead.` }

    let name = args.name ?? slugOf(fields.description ?? '')
    for (let n = 2; named(name); n += 1) name = `${slugOf(fields.description ?? '').slice(0, 36)}-${n}`
    const after = withPast({ name, ...fields, added: byTheUser(), source: { kind: 'window' }, version: nextVersion() })
    memories = [after, ...memories]
    return { saved: true, memory: after, change: record({ name, before: null, after }) }
  }

  function save(args: MemorySave) {
    const description = args.description.trim()
    if (!description) return { saved: false, message: 'A memory needs a description.' }
    if (SECRET.test(`${description} ${args.text ?? ''}`)) {
      return { saved: false, message: 'That looks like a secret: a password, a key, a token or a card number. hobkin does not keep those.' }
    }

    const fields: Partial<MemoryEntry> = {
      description,
      kind: args.kind,
      text: args.text ?? '',
      private: args.private === true,
      ...(args.until ? { until: args.until } : {}),
    }
    return args.version === undefined ? add(args, fields) : change(args, fields)
  }

  function forget({ name, version }: MemoryForget) {
    const before = named(name)
    if (!before) return { forgot: false, message: 'That memory is not here any more.' }
    if (version !== undefined && before.version !== version) return { forgot: false, message: 'It changed since the page read it. Look at it again first.' }

    memories = memories.filter((memory) => memory !== before)
    return { forgot: true, change: record({ name, before, after: null }) }
  }

  /** Takes a change back: a forget is restored, an add is forgotten, a change reads as before. Refused once it changed again. */
  function undo({ change: id }: MemoryUndo) {
    const done = changes.get(id)
    if (!done) return { ok: false, reason: 'There is nothing to undo for that.' }
    const current = named(done.name)

    if (done.after === null) {
      if (current) return { ok: false, reason: 'A memory of that name is here again already.' }
      if (done.before) memories = [{ ...done.before, version: nextVersion() }, ...memories]
    } else {
      if (!current || current.version !== done.after.version) return { ok: false, reason: 'It changed since. Edit it instead.' }
      const restored = done.before ? { ...done.before, version: nextVersion() } : null
      memories = restored ? memories.map((memory) => (memory === current ? restored : memory)) : memories.filter((memory) => memory !== current)
    }

    changes.delete(id)
    return { ok: true }
  }

  let nowGrant: { receipt: string; version: string; before: string[] } | undefined
  function changeNow({ action, item, text, version, row, receipt }: MemoryNowChange) {
    if (version !== nowVersion) return { ok: false, reason: 'The list changed since the page read it. Look at it again first.' }
    if (action === 'undo') {
      if (!nowGrant || nowGrant.version !== version || nowGrant.receipt !== receipt) return { ok: false, reason: 'That change is not current.' }
      lines = nowGrant.before
      nowGrant = undefined
      nowVersion = `sample-now-${++serial}`
      return { ok: true, now: [...lines], nowVersion }
    }
    const before = [...lines]
    const words = text?.trim() ?? ''
    if (action !== 'remove' && !words) return { ok: false, reason: 'Write the line first.' }
    if (words.length > 200) return { ok: false, reason: 'A line holds at most 200 characters.' }

    if (action === 'add') {
      if (lines.length >= MEMORY_NOW_MAX) return { ok: false, reason: `The list is full: ${MEMORY_NOW_MAX} lines. Remove one first.` }
      lines = [...lines, words]
    } else {
      const at = row === undefined ? lines.indexOf(item ?? '') : row - 1
      if (at < 0 || lines[at] !== item) return { ok: false, reason: 'That line is not on the list any more.' }
      lines = action === 'remove' ? lines.toSpliced(at, 1) : lines.with(at, words)
    }

    nowVersion = `sample-now-${++serial}`
    nowGrant = { before, version: nowVersion, receipt: `sample-now-change-${serial}` }
    return { ok: true, now: [...lines], nowVersion, receipt: nowGrant.receipt }
  }

  const list = (): MemoryList => ({ memories: memories.map(withPast), now: [...lines], nowVersion })

  /** Answers a memory command as a host would, on the sample. */
  const send = async (name: MemoryCommand, args: object): Promise<unknown> => {
    if (name === 'memory.list') return list()
    if (name === 'memory.save') return save(args as MemorySave)
    if (name === 'memory.forget') return forget(args as MemoryForget)
    if (name === 'memory.undo') return undo(args as MemoryUndo)
    return changeNow(args as MemoryNowChange)
  }

  return { send }
}
