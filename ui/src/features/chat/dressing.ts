import { useEffect } from 'react'
import { create } from 'zustand'
import { LONGEST_DRESSED, type Gloss, type ReplyRole, type ReplySurface } from '#shared/protocol/replies.ts'
import { useHost } from '../../lib/host/hooks.ts'
import { runCommand } from '../../lib/host/client.ts'

/**
 * The glosses integrations give the replies the window shows (_specs/093-reply-glosses). The window asks the host only
 * when an integration changes replies, and only about a conversation's newest words: its newest finished reply, mid-turn
 * or final, and the user's newest message, once near the view, a few at a time, newest asked first. Older words show
 * what they were told while they were newest and ask nothing more, so a long conversation costs no more. What it was
 * told is kept for the version it was told under. A new version, such as after the user changed a setting, drops it,
 * and the newest words ask again.
 */

/** How many replies are asked about at once. */
const AT_ONCE = 2
/** How many answers are kept. The least lately asked go first. */
const KEPT = 500

const NONE: readonly Gloss[] = []

interface Dressings {
  /** The version the answers were given under. */
  version: string | null
  /** The glosses by reply, empty for a reply shown as written. */
  answers: ReadonlyMap<string, readonly Gloss[]>
}

const useDressings = create<Dressings>(() => ({ version: null, answers: new Map() }))

interface Asked {
  key: string
  text: string
  surface: ReplySurface
  role: ReplyRole
}

/** Replies waiting to be asked about, the newest last, and the ones being asked about now. */
let waiting: Asked[] = []
const asking = new Set<string>()

const keyOf = (surface: ReplySurface, role: ReplyRole, text: string) => `${surface}\u0000${role}\u0000${text}`

/** Starts over for a new version: what was told and what waits belong to the old one. */
function settleVersion(version: string): void {
  if (useDressings.getState().version === version) return
  waiting = []
  asking.clear()
  useDressings.setState({ version, answers: new Map() })
}

function keep(version: string, key: string, glosses: readonly Gloss[]): void {
  const { version: now, answers } = useDressings.getState()
  if (now !== version) return
  const next = new Map(answers)
  next.delete(key)
  next.set(key, glosses)
  for (const oldest of next.keys()) {
    if (next.size <= KEPT) break
    next.delete(oldest)
  }
  useDressings.setState({ answers: next })
}

/** Asks about the newest waiting replies, up to AT_ONCE at a time. */
function pump(): void {
  const { version } = useDressings.getState()
  while (version && asking.size < AT_ONCE && waiting.length) {
    const next = waiting.pop()!
    if (asking.has(next.key) || useDressings.getState().answers.has(next.key)) continue
    asking.add(next.key)
    // An agent's reply goes as before; only the user's own words say whose they are.
    runCommand('replies.dress', { text: next.text, surface: next.surface, ...(next.role === 'user' ? { role: next.role } : {}) })
      // A host that cannot dress it shows it as written, and is not asked again under this version.
      .then(({ glosses }) => glosses, () => NONE)
      .then((glosses) => {
        if (!asking.delete(next.key)) return
        keep(version, next.key, glosses.length ? glosses : NONE)
        pump()
      })
  }
}

/** Puts a reply in line to be asked about, as the newest. */
function want(version: string, surface: ReplySurface, role: ReplyRole, text: string): void {
  settleVersion(version)
  const key = keyOf(surface, role, text)
  if (asking.has(key) || useDressings.getState().answers.has(key)) return
  waiting = [...waiting.filter((each) => each.key !== key), { key, text, surface, role }]
  pump()
}

/** Takes a reply out of line, if it still waits: its words are no longer the newest. One being asked about goes on. */
function unwant(key: string): void {
  waiting = waiting.filter((each) => each.key !== key)
}

/**
 * The glosses for a finished reply, or for the user's own message (`role`), or null to show it as written: while no
 * integration changes replies, before the answer comes, and when it came with none. `ask` is false unless the words
 * are their conversation's newest and near the view; nothing is asked then, and an answer already given still shows.
 * Words that stop asking before their turn comes leave the line.
 */
export function useGlosses(text: string | null, surface: ReplySurface, ask: boolean, role: ReplyRole = 'assistant'): readonly Gloss[] | null {
  const version = useHost((state) => state.replies?.version ?? null)
  return useGlossesAtVersion(version, text, surface, ask, role)
}

/** A list can read the version once for all its rows, including those that only display a previous answer. */
export function useGlossesAtVersion(version: string | null, text: string | null, surface: ReplySurface, ask: boolean, role: ReplyRole): readonly Gloss[] | null {
  const asked = Boolean(version && text && text.length <= LONGEST_DRESSED && /\S/.test(text))
  const glosses = useDressings((state) => (asked && state.version === version ? (state.answers.get(keyOf(surface, role, text!)) ?? null) : null))
  useEffect(() => {
    if (!(asked && ask)) return
    want(version!, surface, role, text!)
    return () => unwant(keyOf(surface, role, text!))
  }, [asked, ask, version, surface, role, text])
  return glosses && glosses.length ? glosses : null
}
