import { useEffect, useId, useMemo, useState, type Dispatch, type KeyboardEvent, type SetStateAction } from 'react'
import type { SlashAgent, SlashCommand } from '#shared/protocol/slash.ts'
import { changeTarget } from '@/app/agent-model.ts'
import { findAgent } from '@/app/running-agents.ts'
import type { ChangeTarget } from '@/features/chat/send-change.ts'
import { closedSlash, slashList, type SlashKey, type SlashState } from '@/features/chat/slash.ts'
import { slashRowId, type SlashPanelProps } from '@/features/chat/SlashPanel.tsx'
import { runCommand, useHost } from '@/lib/host/index.ts'
import { agentCommands, agentSlashKey, agentSlashSent, type AgentSlashKeyResult, type AgentSlashRun } from './agent-slash.ts'

const LIST_KEYS: readonly string[] = ['ArrowDown', 'ArrowUp', 'Tab', 'Enter', 'Escape'] satisfies SlashKey[]

interface AgentSlashOptions {
  /** Whose own session the commands are for, or null for a sample agent, which has none. */
  agent: SlashAgent | null
  /** What the message box holds, and how to change it. */
  text: string
  setText: (text: string) => void
  /** Whether the box takes messages now. A finished agent's lists nothing. */
  open: boolean
  /** A command was chosen: the choice of tier or model to open, or one its session offers to run. */
  onRun: (run: AgentSlashRun) => void
}

/**
 * The list of commands over an agent's message box, as the main chat has it over its own: what Pi offers that agent's
 * session, asked when the page opens, each time a message starts with a slash and after a command ran, plus the
 * window's /model and /effort. The keyboard stays in the box, which is the list's combobox.
 */
export function useAgentSlash({ agent, text, setText, open, onRun }: AgentSlashOptions) {
  const [pi, setPi] = useState<readonly SlashCommand[]>([])
  const [loaded, setLoaded] = useState<string|null>(null)
  const home = useHost(state => state.home), epoch = useHost(state => state.epoch), link = useHost(state => state.link)
  // The list's state for the text it was made for. New text opens the list again, on the best match.
  const [kept, setKept] = useState<{ text: string; state: SlashState }>({ text, state: closedSlash })
  const [ran, setRan] = useState(0)
  const listId = useId()
  const isDurable = Boolean(agent && 'hobkin' in agent)
  const commands = useMemo(() => agentCommands(pi, { recap: isDurable }), [pi, isDurable])
  const state = kept.text === text ? kept.state : closedSlash
  const list = open ? slashList(text, commands, state) : null

  // `who` names the agent, so a new object for the same one asks nothing.
  const who = agent && ('run' in agent ? `run:${agent.run}` : `hobkin:${agent.hobkin}`)
  const seat = `${home ?? ''}:${epoch}:${who ?? ''}`
  const typing = text.startsWith('/')
  useEffect(() => {
    if (!agent || !open || link !== 'open') return
    let current = true
    runCommand('slash.list', agent).then(
      ({ commands: listed }) => {
        if (current) { setPi(listed); setLoaded(seat) }
      },
      // Without the list a slash is the start of a message, as before the agent's session could be asked.
      () => {},
    )
    return () => {
      current = false
    }
  }, [who, open, typing, ran, seat, link])

  const apply = (result: AgentSlashKeyResult) => {
    setKept({ text: result.text ?? text, state: result.state })
    if (result.text !== undefined) setText(result.text)
    if (result.run) onRun(result.run)
  }

  /** The list's keys come first while it is open. True when the key was the list's. */
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): boolean => {
    if (!list || event.nativeEvent.isComposing) return false

    const plain = !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey
    const listKey = plain && LIST_KEYS.includes(event.key)
    const result = listKey ? agentSlashKey({ text, commands, state }, event.key as SlashKey) : null
    if (result) {
      event.preventDefault()
      apply(result)
      return true
    }

    // The frame leaves Tab to an open list, so with nothing to complete it must not walk the keyboard out of the box.
    if (event.key !== 'Tab') return false
    event.preventDefault()
    return true
  }

  const reach = (index: number) => setKept({ text, state: { ...state, selected: index } })
  const panel: SlashPanelProps = {
    list,
    owner: agent ? ('run' in agent ? `job:${agent.run}` : `durable:${agent.hobkin}`) : undefined,
    id: listId,
    onReach: reach,
    onChoose: (index) => {
      const result = agentSlashKey({ text, commands, state: { ...state, selected: index } }, 'Enter')
      if (result) apply(result)
    },
  }

  // While the list is open the box is its combobox, which is also how the frame knows to leave Tab to the list.
  const inputProps = list
    ? {
        role: 'combobox',
        'aria-expanded': true,
        'aria-controls': listId,
        'aria-autocomplete': 'list' as const,
        'aria-activedescendant': list.selected === null ? undefined : slashRowId(listId, list.selected),
      }
    : {}

  return {
    panel,
    inputProps,
    onKeyDown,
    /** What a finished message does when it is a command, or null when it is a message. */
    sent: (message: string) => agentSlashSent(message, commands),
    /** Whose a listed command is: Pi's, or Claude Code's for an agent on Claude Code. */
    sourceOf: (name: string) => commands.find((command) => command.name === name)?.source,
    /** A command ran: its count changed, which can change the order of the list. */
    counted: () => setRan((count) => count + 1),
    drive: {
      commands: () => open && link === 'open' && loaded === seat ? commands : null,
      completes: (name:string) => {
        const at = list?.rows.findIndex(row => row.name === name) ?? -1
        if (!list || at < 0 || loaded !== seat || !open) return false
        const result = agentSlashKey({text,commands,state:{...state,selected:at}}, 'Tab')
        if (!result || result.run || !result.text) return false
        apply(result); return true
      },
      reach: (name:string) => {
        const at=list?.rows.findIndex(row=>row.name===name)??-1
        if(at<0||loaded!==seat||!open)return false
        reach(at);return true
      },
      cancel: () => {
        const result = open && agentSlashKey({text,commands,state}, 'Escape')
        if (!result || result.run) return false
        apply(result); return true
      },
    },
  }
}

interface PageSlashOptions extends Omit<AgentSlashOptions, 'onRun' | 'setText'> {
  /** The agent's id in the window's lists: a run's id, or a durable hobkin's agent id. */
  agentId: string
  setText: Dispatch<SetStateAction<string>>
  /** The lines under the box: why not, or what was done. */
  setProblem: (why: string | null) => void
  setSaid: (said: string | null) => void
  /** Pi took the command as a message, as it takes a template or a skill: the page shows it as sent. */
  onSent: (words: string, sent: { run: string; started: boolean }) => void
  /** Claude Code answered an info command by itself, such as /usage: the page shows its words (079-claude-code-commands). */
  onShown: (answer: CommandAnswer) => void
  /** Durable hobkins show a two-line floating brief on `/recap`. */
  onRecap?: (options: { fresh: boolean }) => void
}

/** What Claude Code or Antigravity said to an info command, for the page to show until the user closes it. */
export interface CommandAnswer {
  /** The command as it was run, such as `/usage`. */
  command: string
  text: string
  source?: 'claude' | 'antigravity'
}

/**
 * The commands of an agent's page, whole: the list over its message box, /model opening the choice of tier or model
 * the dock's pill has (`AgentSlashOver` draws both), and its session's commands run there, with what came
 * of each said under the box.
 */
export function usePageSlash({ agentId, agent, text, setText, open, setProblem, setSaid, onSent, onShown, onRecap }: PageSlashOptions) {
  // Where /model's choice sends a change, once it was opened, and whether it is open now.
  const [target, setTarget] = useState<ChangeTarget | null>(null)
  const [choosing, setChoosing] = useState(false)

  const runListed = async (name: string, args: string) => {
    if (!agent) return
    const words = args ? `${name} ${args}` : name
    setText('')
    const source = slash.sourceOf(name)
    // Claude Code and Antigravity answer in a process of their own, which takes a moment, so the line under the box says it is asked.
    if (source === 'claude') setSaid(`Asking Claude Code for ${name}…`)
    else if (source === 'antigravity') setSaid(`Asking Antigravity for ${name}…`)
    try {
      const done = await runCommand('slash.run', { name, ...(args ? { args } : {}), ...agent })
      if (done.sent) onSent(words, done.sent)
      if (done.shown) {
        onShown({
          command: words,
          text: done.shown,
          ...(source === 'claude' || source === 'antigravity' ? { source } : {}),
        })
      }
      setSaid(done.said ?? null)
      slash.counted()
    } catch (error) {
      setSaid(null)
      setProblem(error instanceof Error ? error.message : String(error))
      // Nothing ran: the words come back to the box, unless the user has written again.
      setText((now) => now || words)
    }
  }

  const run = (asked: AgentSlashRun) => {
    setProblem(null)
    setSaid(null)
    if (asked.kind === 'recap') {
      onRecap?.({ fresh: asked.fresh })
      return
    }
    if (asked.kind === 'session') {
      void runListed(asked.name, asked.args)
      return
    }

    // The agent as it is now: a run that waits for its time, or one that has left the list, says why it keeps its model.
    const found = findAgent(agentId)
    const offer = found ? changeTarget(found) : { why: 'It has left the list, so it has no model to change.' }
    if ('why' in offer) return setProblem(offer.why)
    setTarget(offer.target)
    setChoosing(true)
  }

  const slash = useAgentSlash({ agent, text, setText, open, onRun: run })
  return {
    panel: slash.panel,
    inputProps: slash.inputProps,
    onKeyDown: slash.onKeyDown,
    /** A finished message that is a command runs as one. True when it was. */
    sendCommand: (message: string): boolean => {
      const asked = slash.sent(message)
      if (!asked) return false
      setText('')
      run(asked)
      return true
    },
    choice: { target, open: choosing, onOpenChange: setChoosing },
    drive: slash.drive,
  }
}

export type PageSlash = ReturnType<typeof usePageSlash>
