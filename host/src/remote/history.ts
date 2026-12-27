import { createHash } from 'node:crypto'
import type { HistoryConversation, HistoryEntry } from '#shared/commands/registry.ts'
import { hobkinOfAgent } from '#shared/protocol/hobkins.ts'
import { pastId, type HistoryItem } from '#shared/remote/history.ts'
import { moment, remoteLine } from './contents.ts'
import { keyed, PAST_FOLLOWS, type ListContent } from './lists.ts'
import { visibleMetadata } from './principal.ts'

export interface PhoneHistoryOptions {
  /** Every conversation there was, and how many titles are still being made. */
  list: () => Promise<{ conversations: readonly HistoryEntry[]; titling?: number }>
  /** One of Companion's, by the name of its file. */
  open: (file: string) => Promise<HistoryConversation>
  /** The agents as hobkin keeps them, also those that ended. */
  agents: () => Promise<Readonly<Record<string, object>>>
  /** Something that was still being read is there now. */
  changed: () => void
  /** Runs something later. */
  later?: (ms: number, run: () => void) => void
}

/** How soon the list is read again for the titles that were still being made. */
const TITLES_MS = 3_000

/** The Mac's History for the phone: the list of all conversations, and an earlier one of Companion's to read. */
export class PhoneHistory {
  readonly #options: PhoneHistoryOptions
  #list: { version: string | undefined; content: ListContent } | null = null
  #isLoading = false
  /** The file of each earlier conversation of Companion's, by the id the phone has for it. */
  #files: ReadonlyMap<string, string> | null = null
  /** The last ones opened, null for one that cannot be read, undefined while it is being read. */
  readonly #opened = new Map<string, HistoryConversation | null | undefined>()

  constructor(options: PhoneHistoryOptions) {
    this.#options = options
  }

  /** The list as `version` of what it is made from has it. Undefined while the first one is being read. */
  list(version: string): ListContent | undefined {
    if (this.#list?.version !== version) this.#load(version)
    return this.#list?.content
  }

  /** An earlier conversation of Companion's. Null when the list has no such one: an id is looked up and never becomes a path. */
  past(id: string): HistoryConversation | null | undefined {
    if (!this.#files) {
      this.#load(undefined)
      return undefined
    }
    const file = this.#files.get(id)
    if (!file) return null
    if (!this.#opened.has(id)) {
      this.#opened.set(id, undefined)
      if (this.#opened.size > PAST_FOLLOWS) this.#opened.delete(this.#opened.keys().next().value!)
      void this.#options.open(file).catch(() => null).then((conversation) => {
        if (this.#opened.has(id)) this.#opened.set(id, conversation)
        this.#options.changed()
      })
    }
    return this.#opened.get(id)
  }

  #load(version: string | undefined): void {
    if (this.#isLoading) return
    this.#isLoading = true
    void Promise.all([this.#options.list(), this.#options.agents()])
      .then(([{ conversations, titling }, agents]) => {
        const files = new Map<string, string>()
        const idOf = (entry: HistoryEntry): string | null => {
          if (entry.source !== 'main') {
            const id = hobkinOfAgent(entry.id), agent = id && agents[id]
            return agent && visibleMetadata(agent) ? id : null
          }
          if (entry.current) return 'main'
          const id = pastId(createHash('sha256').update(entry.id).digest('hex'))
          files.set(id, entry.id)
          return id
        }
        const items = conversations.flatMap((entry): HistoryItem[] => {
          const id = idOf(entry)
          return id ? [keyed({ id, title: remoteLine(entry.title, 'Conversation'), at: moment(entry.at) ?? 0, messages: entry.messages, source: entry.source })] : []
        })
        this.#files = files
        this.#list = { version, content: { items: items.sort((left, right) => left.at - right.at), start: true } }
        if (titling) (this.#options.later ?? laterOn)(TITLES_MS, () => {
          if (this.#list) this.#list.version = undefined
          this.#options.changed()
        })
        return true
      })
      // It keeps what it had, and the next look reads it again.
      .catch(() => false)
      .then((isRead) => {
        this.#isLoading = false
        if (isRead) this.#options.changed()
      })
  }
}

function laterOn(ms: number, run: () => void): void {
  setTimeout(run, ms).unref()
}
