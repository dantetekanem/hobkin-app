/**
 * An agent's finished reply as an integration shows it (_specs/093-reply-glosses). The agent's words stay as written:
 * an integration only names some of them and what draws in their place, and the window keeps the original a hover
 * away. The user's own messages are asked about too, so an integration can mark their mistakes. The window asks with
 * `replies.dress` and plays a gloss with `replies.say`.
 */

/** Where the user reads a reply: hobkin's main conversation, a durable hobkin, or the main conversation's History. */
export type ReplySurface = 'main' | 'durable' | 'history'

export const REPLY_SURFACES: readonly ReplySurface[] = ['main', 'durable', 'history']

/** Whose words: an agent's reply, or the user's own message. */
export type ReplyRole = 'assistant' | 'user'

export const REPLY_ROLES: readonly ReplyRole[] = ['assistant', 'user']

/**
 * How a gloss draws. `gloss`: the shown words in place of the words as written, which the hover card says. `fix`: the
 * user's own words stay, marked as a mistake, and the hover card gives the shown words as the better ones, with the
 * note saying why.
 */
export type GlossKind = 'gloss' | 'fix'

/** The longest reply the window sends to be dressed. A longer one shows as written. */
export const LONGEST_DRESSED = 60_000

/** The most glosses one reply takes, and the longest words of one. */
export const MOST_GLOSSES = 80
export const LONGEST_GLOSS = 240

/**
 * Words of a reply drawn differently: `text`, as the agent wrote it in one run of the reply's prose, draws as `shown`.
 * The hover card says `note`, the words as written unless the integration says otherwise.
 */
export interface Gloss {
  text: string
  shown: string
  note: string
  /** The language of `shown`, as a BCP 47 tag such as `fr-CA`, or null when it is not one. */
  lang: string | null
  /** The integration that gave it, by id, and by the name the hover card says. */
  by: string
  from: string
  /** Whether the hover card offers Play, which asks `by` for `shown` as speech. */
  say: boolean
  kind: GlossKind
}

/** What the host answers for one reply. No glosses: show it as written. */
export interface Dressing {
  glosses: Gloss[]
}

/** Speech for a gloss: audio as base64, in a format the window decodes itself (WAV). */
export interface Spoken {
  audio: string
  type: string
}

/** Result of playing a gloss's speech directly on this Mac. `played: false` lets the window play it via `replies.say`. */
export type Played = { played: true; durationMs: number } | { played: false }

/**
 * The window's part of the host's state. `version` is null when no integration changes replies, so the window asks
 * nothing. It changes whenever an integration would answer differently, such as when the user changes a setting, and
 * the window then asks again for what it shows.
 */
export interface RepliesFacts {
  version: string | null
}

const BCP47 = /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8}){0,3}$/

/**
 * What an integration gave, as glosses the window can trust: words within the limits, a real language tag or none,
 * no words twice, at most MOST_GLOSSES. Anything else is left out, never refused.
 */
export function cleanGlosses(given: unknown, { by, from, speaks }: { by: string; from: string; speaks: boolean }): Gloss[] {
  if (!Array.isArray(given)) return []
  const glosses: Gloss[] = []
  const seen = new Set<string>()
  for (const each of given as unknown[]) {
    if (glosses.length >= MOST_GLOSSES) break
    if (!each || typeof each !== 'object') continue
    const { text, shown, note, lang, say, kind } = each as Record<string, unknown>
    if (typeof text !== 'string' || typeof shown !== 'string') continue
    const words = text.trim()
    const instead = shown.replace(/\s+/g, ' ').trim()
    if (!words || !instead || words.length > LONGEST_GLOSS || instead.length > LONGEST_GLOSS || words.includes('\n') || words === instead) continue
    if (seen.has(words)) continue
    seen.add(words)
    const fix = kind === 'fix'
    glosses.push({
      text: words,
      shown: instead,
      // A fix without a note has nothing more to say than its better words.
      note: typeof note === 'string' && note.trim() ? note.replace(/\s+/g, ' ').trim().slice(0, LONGEST_GLOSS * 2) : fix ? '' : words,
      lang: typeof lang === 'string' && BCP47.test(lang) ? lang : null,
      by,
      from,
      say: speaks && say !== false,
      kind: fix ? 'fix' : 'gloss',
    })
  }
  return glosses
}
