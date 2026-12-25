import { readFileSync } from 'node:fs'
import { atomicJson } from 'hobkin/src/cli/config.mjs'
import type { MacUse } from 'hobkin/src/cli/confirm-routine.mjs'
import { PRESENT_MS } from 'hobkin/src/cli/pending.mjs'
import { PHONE_WORDS_MAX } from '#shared/protocol/hobkins.ts'
import type { Notice, NoticePhone } from '#shared/remote/notices.ts'
import { NOTICE_KEPT_MS, type PushAnswer } from './apple-push.ts'
import { remoteLine } from './contents.ts'

/**
 * Decides when an agent's message goes to the user's iPhone: at once while they are away from this Mac, once they
 * leave it when they are here, and never when they have read it. `_specs/104-phone-notifications` has the rules, and
 * `_specs/tla/remote/PhoneNotice.tla` proves them for every order of events.
 */

const HOUR_MS = 3_600_000
const MOST_AN_HOUR = 6
const FIRST_RETRY_MS = 30_000
const LAST_RETRY_MS = 600_000

const SAY_IT = 'Say it in your answer.'
const NO_PHONE = `Nothing was sent: no iPhone takes messages from this Mac now. ${SAY_IT}`
const TOO_LONG = `Nothing was sent: write 1 to ${PHONE_WORDS_MAX} characters for the iPhone.`
const UNREAD = `Nothing was sent: the user has not looked at your last message to the iPhone, and it is less than an hour old. ${SAY_IT}`
const TOO_MANY = `Nothing was sent: the iPhone got six messages from this Mac in the last hour, the most there may be. ${SAY_IT}`
const SENT = "Apple has it for the user's iPhone. Say the same in your answer."
const HELD = 'The user is at the Mac, so nothing went to the iPhone. hobkin sends it there if they leave before they have seen this conversation. Say the same in your answer.'
const LATER = 'Apple cannot be reached now. hobkin keeps the message and tries again. Say the same in your answer.'

/** A message that went out within the last hour. */
interface Sent { agent: string; at: number; isRead: boolean }

export interface PhoneNoticesOptions {
  /** Where what waits is kept. */
  file: () => string
  /** Whether this Mac's screen is unlocked, and how long nobody touched it: null when it does not say. */
  use: () => Promise<MacUse>
  /** The phone that takes messages, null for none, and undefined while hobkin does not know yet. */
  phone: () => NoticePhone | null | undefined
  /** When the agent's last turn ended, once its conversation has been on this Mac's screen since. Null until then. */
  seenSince: (agent: string) => number | null
  send: (phone: NoticePhone, notice: Notice) => Promise<PushAnswer>
  /** Apple does not know this phone any more. */
  gone: (phone: NoticePhone) => Promise<void>
  log?: (line: string) => void
  now?: () => number
  /** Runs `work` once after `ms`, until the function it returns is called. */
  setTimer?: (work: () => void, ms: number) => () => void
}

const timeout = (work: () => void, ms: number) => {
  const timer = setTimeout(work, ms)
  timer.unref()
  return () => clearTimeout(timer)
}

export class PhoneNotices {
  readonly #o: PhoneNoticesOptions
  readonly #now: () => number
  /** The message each agent has waiting, oldest first. */
  readonly #held = new Map<string, Notice>()
  /** The agents with a message on its way to Apple, and whether the user has read it meanwhile. */
  readonly #going = new Map<string, { isRead: boolean }>()
  readonly #answers = new WeakMap<Notice, Promise<PushAnswer>>()
  #sent: Sent[] = []
  #looking: Promise<void> | null = null
  #next: Promise<void> | null = null
  #stopTimer: (() => void) | null = null
  #failures = 0

  constructor(options: PhoneNoticesOptions) {
    this.#o = options
    this.#now = options.now ?? Date.now
    try {
      const { held, sent } = JSON.parse(readFileSync(options.file(), 'utf8')) as { held: Notice[]; sent: Sent[] }
      for (const notice of held) this.#held.set(notice.agent, notice)
      this.#sent = sent
    } catch {
      // Nothing was kept, or nothing that can be read.
    }
  }

  /** Whether a phone takes messages now. */
  get isReady(): boolean {
    return !!this.#o.phone()
  }

  /** An agent's words for the phone. Answers with what became of them, and throws why nothing was sent. */
  async tell({ id, title }: { id: string; title: string }, words: string): Promise<string> {
    if (!this.#o.phone()) throw Error(NO_PHONE)
    const text = typeof words === 'string' && words.trim().length <= PHONE_WORDS_MAX ? remoteLine(words, '', PHONE_WORDS_MAX * 3) : ''
    if (!text) throw Error(TOO_LONG)
    const now = this.#now()
    this.#sent = this.#sent.filter(({ at }) => now - at < HOUR_MS)
    if (this.#going.has(id) || this.#sent.some(({ agent, isRead }) => agent === id && !isRead)) throw Error(UNREAD)
    const others = [...this.#held.keys()].filter((agent) => agent !== id).length + this.#going.size
    if (this.#sent.length + others >= MOST_AN_HOUR) throw Error(TOO_MANY)

    const notice = { agent: id, title: remoteLine(title, 'An agent'), text, at: now }
    this.#held.set(id, notice)
    this.#keep()
    await this.look()
    const answer = await this.#answers.get(notice)
    if (!answer) return HELD
    if (answer.outcome === 'gone') throw Error(NO_PHONE)
    if (answer.outcome === 'refused') throw Error(`Nothing was sent: Apple refused it (${answer.reason}). ${SAY_IT}`)
    return answer.outcome === 'taken' ? SENT : this.#held.has(id) ? LATER : HELD
  }

  /** The user looked at this conversation, or wrote to it. */
  read(agent: string): void {
    const going = this.#going.get(agent)
    if (going) going.isRead = true
    const unread = this.#sent.filter((row) => row.agent === agent && !row.isRead)
    for (const row of unread) row.isRead = true
    if (this.#held.delete(agent) || unread.length) this.#keep()
  }

  /** Looks whether the user is here, and lets go, keeps or drops each message by it. Calls during one look share the next. */
  look(): Promise<void> {
    if (!this.#held.size) return Promise.resolve()
    if (this.#looking) {
      return (this.#next ??= this.#looking.then(() => {
        this.#next = null
        return this.look()
      }))
    }
    return (this.#looking = this.#decide().finally(() => { this.#looking = null }))
  }

  async #decide(): Promise<void> {
    const { isUnlocked, idleMs } = await this.#o.use().catch((): MacUse => ({ isUnlocked: false, idleMs: null }))
    const now = this.#now(), phone = this.#o.phone(), before = this.#held.size
    if (phone === undefined) return
    const isHere = isUnlocked && idleMs !== null && idleMs < PRESENT_MS
    for (const notice of [...this.#held.values()]) {
      const seen = this.#o.seenSince(notice.agent)
      // The answer may have come up in front of an empty chair, so a hand on the Mac since then is part of seeing it.
      const isSeen = seen !== null && idleMs !== null && now - idleMs >= seen
      if (!phone || isSeen || now - notice.at > NOTICE_KEPT_MS) this.#held.delete(notice.agent)
      else if (!isHere && !this.#going.has(notice.agent)) this.#send(phone, notice)
    }
    if (this.#held.size !== before) this.#keep()
    if (isHere) this.#lookIn(PRESENT_MS - idleMs)
  }

  /** The message is out of the file before the request leaves, so a restart never sends it twice. */
  #send(phone: NoticePhone, notice: Notice): void {
    this.#held.delete(notice.agent)
    this.#keep()
    this.#going.set(notice.agent, { isRead: false })
    this.#answers.set(notice, this.#o.send(phone, notice).then((answer) => this.#settle(phone, notice, answer)))
  }

  async #settle(phone: NoticePhone, notice: Notice, answer: PushAnswer): Promise<PushAnswer> {
    const { agent } = notice, { outcome, reason } = answer, isRead = this.#going.get(agent)!.isRead
    this.#going.delete(agent)
    this.#failures = outcome === 'later' ? this.#failures + 1 : 0
    if (outcome === 'taken') this.#sent.push({ agent, at: this.#now(), isRead })
    else this.#o.log?.(`iPhone message: ${outcome} (${reason})`)
    if (outcome === 'later' && !isRead && !this.#held.has(agent)) this.#held.set(agent, notice)
    if (outcome === 'gone') await this.#o.gone(phone).catch(() => {})
    this.#keep()
    if (outcome === 'later') this.#lookIn(Math.min(LAST_RETRY_MS, FIRST_RETRY_MS * 2 ** (this.#failures - 1)))
    return answer
  }

  #lookIn(ms: number): void {
    this.#stopTimer?.()
    this.#stopTimer = null
    if (!this.#held.size) return
    this.#stopTimer = (this.#o.setTimer ?? timeout)(() => {
      this.#stopTimer = null
      void this.look()
    }, Math.max(1_000, ms))
  }

  #keep(): void {
    try {
      atomicJson(this.#o.file(), { held: [...this.#held.values()], sent: this.#sent })
    } catch (error) {
      this.#o.log?.(`iPhone messages could not be kept: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
}
