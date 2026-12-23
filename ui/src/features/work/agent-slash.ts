import type { SlashCommand } from '#shared/protocol/slash.ts'
import { slashCommandIn, slashKey, type SlashKey, type SlashState } from '../chat/slash.ts'

/**
 * The commands of an agent's message box, for a message that starts with a slash: the window's own for how the agent
 * works, then what that agent's own session offers (`slash.list` with the agent): Pi's commands, or Claude Code's for an
 * agent on Claude Code (079-claude-code-commands). The list and its keys are the main
 * chat's (`chat/slash.ts`); this says what choosing a command does here. Pure, so the rules are tested without a window.
 */

const MODEL = '/model'
const EFFORT = '/effort'
const RECAP = '/recap'

/** The window's own: /model opens the choice of tier or model the dock's pill has, and /effort takes a level after it. */
const OWN: readonly SlashCommand[] = [
  { name: MODEL, description: 'choose its tier or model', source: 'hobkin', count: 0 },
  { name: EFFORT, description: 'set its thinking level, such as /effort high', source: 'hobkin', count: 0 },
]

/** Durable hobkins also offer a universal catch-up brief across Pi, Claude Code, and Antigravity. */
const RECAP_COMMAND: SlashCommand = {
  name: RECAP,
  description: 'show a brief of what this session is about, what was done, and what is pending',
  source: 'hobkin',
  count: 0,
}

/** The window's own first, then the session's, leaving out one of the session's that takes the same name. */
export function agentCommands(offered: readonly SlashCommand[], options?: { recap?: boolean }): SlashCommand[] {
  const own = options?.recap ? [...OWN, RECAP_COMMAND] : OWN
  return [...own, ...offered.filter(({ name }) => !own.some((item) => item.name === name))]
}

/** What a chosen command does: open the choice of tier or model, show a brief, or run one its session offers there. */
export type AgentSlashRun = { kind: 'model' } | { kind: 'recap'; fresh: boolean } | { kind: 'session'; name: string; args: string }

export interface AgentSlashKeyResult {
  state: SlashState
  /** What the input holds now, when the key changed it. */
  text?: string
  run?: AgentSlashRun
}

/**
 * What a key does while the list is open, or null when the key is not the list's, as in the main chat. Enter on /model
 * opens the choice; on /effort it writes the command out, ready for its level, since it means nothing alone.
 */
export function agentSlashKey(input: { text: string; commands: readonly SlashCommand[]; state: SlashState }, key: SlashKey): AgentSlashKeyResult | null {
  const result = slashKey(input, key)
  if (!result) return null

  const { state, text, run } = result
  if (!run) return text === undefined ? { state } : { state, text }
  if (run.name === EFFORT) return { state, text: `${EFFORT} ` }

  const chosen: AgentSlashRun =
    run.name === MODEL
      ? { kind: 'model' }
      : run.name === RECAP
        ? { kind: 'recap', fresh: false }
        : { kind: 'session', name: run.name, args: '' }
  return { state, text: '', run: chosen }
}

/**
 * What a finished message does when it is a command: a bare /model opens the choice, /recap shows the two-line brief,
 * and one its session offers runs with what follows it. Null for anything else, a /model or /effort line with words
 * after it included, which changes the agent as it did before the list (`changeLine`).
 */
export function agentSlashSent(text: string, commands: readonly SlashCommand[]): AgentSlashRun | null {
  const command = slashCommandIn(text.trim(), commands)
  if (!command || command.name === EFFORT) return null
  if (command.name === MODEL) return command.args ? null : { kind: 'model' }
  if (command.name === RECAP) return { kind: 'recap', fresh: /^(?:fresh|refresh|again)$/i.test(command.args.trim()) }
  return { kind: 'session', ...command }
}
