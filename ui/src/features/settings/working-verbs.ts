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

export { DEFAULT_WORKING_VERBS, readWorkingVerbs } from 'hobkin/src/cli/structured-preferences.mjs'

const VERB_MOST = 40

/** The verbs in a list's text: one a line, trimmed, without an ellipsis typed after one, and no blank lines. Anything but text has none. */
export function verbsOf(text: unknown): string[] {
  if (typeof text !== 'string') return []
  return text
    .split('\n')
    .map((line) => line.trim().replace(/(?:\.{3}|…)+$/, '').trim().slice(0, VERB_MOST))
    .filter(Boolean)
}
