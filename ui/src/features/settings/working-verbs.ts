/**
 * The verbs the working line over a talk box says while an agent works, one list for each thing it can be doing: thinking,
 * running a command or tool, or working (the user, 2026-12-03: "the verbs should be related to each action 'Working',
 * 'Thinking', 'Running'"). Settings keeps each list as the text the user wrote, one verb a line. Each action's own word
 * always comes first, so an empty list says just that word.
 */

export type WorkingAction = 'thinking' | 'running' | 'working'

export const WORKING_ACTIONS: readonly WorkingAction[] = ['thinking', 'running', 'working']

/** The word each action says first, and the one its list is named by in Settings. */
export const ACTION_WORD: Readonly<Record<WorkingAction, string>> = { thinking: 'Thinking', running: 'Running', working: 'Working' }

/** Each action's verbs, as the user wrote them. */
export type WorkingVerbs = Readonly<Record<WorkingAction, string>>

export const DEFAULT_WORKING_VERBS: WorkingVerbs = {
  thinking: ['Thinking', 'Pondering', 'Reasoning', 'Mulling', 'Considering', 'Weighing', 'Musing', 'Reflecting'].join('\n'),
  running: ['Running', 'Executing', 'Crunching', 'Processing', 'Churning', 'Computing'].join('\n'),
  working: ['Working', 'Crafting', 'Shaping', 'Building', 'Tinkering', 'Assembling', 'Forging', 'Polishing'].join('\n'),
}

/** The one list an earlier build kept, by default: it gives way to the lists above. */
const EARLIER_DEFAULT = [
  'Pondering', 'Brewing', 'Cogitating', 'Mulling', 'Percolating', 'Simmering', 'Noodling', 'Ruminating', 'Conjuring', 'Tinkering',
  'Musing', 'Crafting', 'Churning', 'Marinating', 'Forging', 'Hatching', 'Wrangling', 'Puzzling', 'Whittling', 'Concocting',
].join('\n')

/** The most of a list's text that is kept, and of a verb that is said. */
const TEXT_MOST = 4_000
const VERB_MOST = 40

/**
 * The setting as storage holds it. Each action's text, cut to its most, and the default for anything else. An earlier
 * build's one list of the user's own becomes the working list.
 */
export function readWorkingVerbs(value: unknown): WorkingVerbs {
  if (typeof value === 'string') return value === EARLIER_DEFAULT ? DEFAULT_WORKING_VERBS : { ...DEFAULT_WORKING_VERBS, working: value.slice(0, TEXT_MOST) }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return DEFAULT_WORKING_VERBS
  const kept = value as Record<string, unknown>
  const text = (action: WorkingAction) => {
    const said = kept[action]
    return typeof said === 'string' ? said.slice(0, TEXT_MOST) : DEFAULT_WORKING_VERBS[action]
  }
  return { thinking: text('thinking'), running: text('running'), working: text('working') }
}

/** The verbs in a list's text: one a line, trimmed, without an ellipsis typed after one, and no blank lines. Anything but text has none. */
export function verbsOf(text: unknown): string[] {
  if (typeof text !== 'string') return []
  return text
    .split('\n')
    .map((line) => line.trim().replace(/(?:\.{3}|…)+$/, '').trim().slice(0, VERB_MOST))
    .filter(Boolean)
}
