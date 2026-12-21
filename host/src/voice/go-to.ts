import type { VoiceActiveContext, VoiceScreenRow } from '#shared/protocol/voice.ts'

/** Where to go, in the words `navigate_hobkin` takes. */
export interface VoicePlace {
  title: string
  args: { screen: string } | { review_id: string } | { action_id: string } | { agent_id: string } | { action: 'back' | 'close' }
}

type Kind = VoiceScreenRow['kind']

const LISTS: Record<string, Kind> = { reviews: 'review', actions: 'action', agents: 'agent' }
const KIND_WORDS: readonly [RegExp, Kind][] = [
  [/\b(reviews?|prs?|pull requests?|changes?)\b/, 'review'],
  [/\b(action items?|actions?|decisions?)\b/, 'action'],
  [/\b(agents?|hobkins?|chats?)\b/, 'agent'],
]
const PLACES: Record<string, number> = {
  first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8, ninth: 9, tenth: 10,
  last: -1, bottom: -1, top: 1,
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
}
/** Words that say "open that row", and nothing about which one. */
const FILLER = new Set('a an the this that open show go to me my please let us lets see review reviews pr prs pull request requests change changes action actions item items decision decisions agent agents hobkin hobkins chat one about called named for on of with number'.split(' '))

const wordsOf = (text: string) => text.toLowerCase().normalize('NFKD').replace(/\p{M}/gu, '').match(/[\p{L}\p{N}]+/gu) ?? []

function placeOf(raw: unknown): number | null {
  if (typeof raw === 'number') return Number.isInteger(raw) && raw !== 0 ? raw : null
  if (typeof raw !== 'string') return null
  const said = raw.trim().toLowerCase().replace(/^#/, '')
  const place = PLACES[said] ?? Number(said.replace(/(st|nd|rd|th)$/, ''))
  return Number.isInteger(place) && place !== 0 ? place : null
}

/** "the second one" says a place. "one" alone does not, and "PR 412" names a change. */
function placeIn(words: readonly string[]): number | null {
  const ordinal = words.find((word) => /^(first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|last|bottom|top|\d{1,2}(st|nd|rd|th))$/.test(word))
  if (ordinal) return placeOf(ordinal)
  const number = words.indexOf('number')
  return number >= 0 ? placeOf(words[number + 1]) : null
}

function kindOnScreen(context: VoiceActiveContext | undefined): Kind | null {
  switch (context?.screen) {
    case 'reviews': case 'review': return 'review'
    case 'actions': return 'action'
    case 'agent': return 'agent'
    default: return null
  }
}

function placeFor(row: VoiceScreenRow): VoicePlace {
  switch (row.kind) {
    case 'review': return { title: row.title, args: { review_id: row.id } }
    case 'action': return { title: row.title, args: { action_id: row.id } }
    case 'agent': return { title: row.title, args: { agent_id: row.id } }
  }
}

/**
 * Finds the place the user pointed at, from what is on their screen and nothing else. Null means the words do not
 * settle it, and hobkin has to think about it.
 */
export function resolveVoicePlace(
  args: Record<string, unknown>,
  context: VoiceActiveContext | undefined,
  screenNamed: (words: string) => string | null,
): VoicePlace | null {
  const what = typeof args.what === 'string' ? args.what.trim() : ''
  const words = wordsOf(what)
  const said = words.join(' ')
  if (/^(go )?back$/.test(said)) return { title: 'back', args: { action: 'back' } }
  if (/^close( (it|this|that))?$/.test(said)) return { title: 'close', args: { action: 'close' } }

  const place = placeOf(args.number) ?? placeIn(words)
  if (place === null) {
    const screen = screenNamed(what) ?? screenNamed(words.filter((word) => !/^(the|my|open|show|go|to|screen|page|please)$/.test(word)).join(' '))
    if (screen) return { title: screen, args: { screen } }
  }

  const rows = context?.rows ?? []
  const kind = LISTS[String(args.list ?? '')] ?? KIND_WORDS.find(([pattern]) => pattern.test(said))?.[1] ?? null
  if (place !== null) {
    const list = rows.filter((row) => row.kind === (kind ?? kindOnScreen(context)))
    const row = place > 0 ? list[place - 1] : list.at(place)
    return row ? placeFor(row) : null
  }

  const names = words.filter((word) => !FILLER.has(word))
  if (names.length === 0) return null
  const named = rows.filter((row) => {
    if (kind && row.kind !== kind) return false
    const has = new Set(wordsOf(`${row.title} ${row.id}`))
    return names.every((name) => has.has(name))
  })
  return named.length === 1 ? placeFor(named[0]!) : null
}
