import type { HistoryConversation, HistoryEntry, HistoryMessage } from '#shared/commands/registry.ts'
import { hobkinAgentId, type HobkinSummary, type HobkinTurn, type KeptNote } from '#shared/protocol/hobkins.ts'

/** The persisted conversation records, including agents no longer in the live agents list. */
export interface AgentHistoryState {
  hobkins?: Record<string, Pick<HobkinSummary, 'id' | 'title' | 'engine' | 'createdAt'> & { titleBy?: 'user' | 'agent' | 'message' | 'none'; state?: string; run?: string | null }>
  runs: Record<string, {
    hobkin?: { id: string; turn: number; asked: string; from?: HobkinTurn['from'] }
    startedAt?: string
    finishedAt?: string
    notes?: KeptNote[]
    result?: { text?: string }
  }>
}

type Run = AgentHistoryState['runs'][string]

function* messages(run: Run): Generator<HistoryMessage> {
  const turn = run.hobkin!
  const from = turn.from
  if (turn.asked) yield {
    role: from && from.kind !== 'user' ? 'assistant' : 'user', text: turn.asked, at: Date.parse(run.startedAt ?? '') || null,
    ...(from && from.kind !== 'user' ? { author: from.kind === 'main' ? 'Main' : from.kind === 'dream' ? 'Dreaming' : from.title } : {}),
  }
  for (const note of run.notes ?? []) if (note.text) yield { role: 'user', text: note.text, at: note.at }
  if (run.result?.text) yield { role: 'assistant', text: run.result.text, at: Date.parse(run.finishedAt ?? '') || null }
}

/** List without retaining message bodies; only collect a transcript when a particular agent is opened. */
export function agentHistory(state: AgentHistoryState, selected?: { id: string; limit: number }, discovery = false) {
  const entries = new Map<string, HistoryEntry>()
  const transcript: HistoryMessage[] = []
  for (const agent of Object.values(state.hobkins ?? {})) {
    const id = hobkinAgentId(agent.id)
    if (!selected || id === selected.id) entries.set(agent.id, {
      id, source: agent.engine.kind === 'claude' ? 'claude' : agent.engine.kind === 'antigravity' ? 'antigravity' : 'agent', title: discovery && agent.titleBy !== 'user' && agent.titleBy !== 'agent' ? 'Untitled conversation' : agent.title,
      at: Date.parse(agent.createdAt), current: false, cut: false, messages: 0,
    })
  }
  const turns = Object.values(state.runs).filter(run => run.hobkin && entries.has(run.hobkin.id))
  if (selected) turns.sort((a, b) => a.hobkin!.turn - b.hobkin!.turn)
  for (const run of turns) {
    const entry = entries.get(run.hobkin!.id)!
    for (const message of messages(run)) {
      entry.messages++
      entry.at = Math.max(entry.at, message.at ?? entry.at)
      if (selected) transcript.push(message)
    }
  }
  const conversations = [...entries.values()].filter(entry => entry.messages > 0)
  const entry = conversations[0]
  const opened: HistoryConversation | null = selected && entry ? {
    ...entry, messages: transcript.slice(-selected.limit).map(message => ({ ...message, text: message.text.slice(0, 8192) })),
    earlier: Math.max(0, transcript.length - selected.limit),
  } : null
  return { conversations, opened }
}
