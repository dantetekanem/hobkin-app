import { createHmac } from 'node:crypto'
import { currentContext, type AgentContext } from '#shared/protocol/context.ts'
import { AGENT_REPORT, FEED_STEPS, type ActivityEntry } from '#shared/protocol/activity.ts'
import type { WireSnapshot } from '#shared/protocol/snapshot.ts'
import { familyOf } from '../../ui/src/features/agent-activity/steps.ts'
import { readAgentSchedules, readScheduleRuns, type ScheduleRunsOf } from '#shared/protocol/schedules.ts'
import { projectSuggestion } from '#shared/protocol/hobkin-project.ts'
import type { HobkinConversation } from '#shared/protocol/hobkins.ts'
import { teamsAgentsOf } from '../../ui/src/features/teams/rules.ts'
import { replyOffers, taskFilesForTurn } from '../../ui/src/features/hobkins/task-files.ts'

export type InspectAction = 'activity' | 'children' | 'schedule-list' | 'schedule-runs' | 'files'
export interface InspectQuery { action: InspectAction; id: string; turn?: number; before?: string }
const HANDLE = /^(?:main:main|durable:[a-f0-9]{8}|job:[A-Za-z0-9][A-Za-z0-9._:-]{0,127})$/
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/
const MAX_PAGE = 40
export function inspectQuery(url: string): InspectQuery | null {
  const match = /^\/agents\/(activity|children|schedule-list|schedule-runs|files)\?id=([^&]+)(?:&turn=(\d{1,9}))?(?:&before=([a-f0-9]{64}))?$/.exec(url)
  if (!match || !HANDLE.test(match[2]!)) return null
  const [, action, id, turn, before] = match
  if (action !== 'activity' && before || action !== 'activity' && action !== 'files' && turn || action === 'files' && !id!.startsWith('durable:') || turn && (!id!.startsWith('durable:') || Number(turn) < 1)) return null
  return { action: action as InspectAction, id: id!, ...(turn ? { turn: Number(turn) } : {}), ...(before ? { before } : {}) }
}

const stamp = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined
const structured = (value: unknown) => typeof value === 'string' && ID.test(value) ? value : undefined
export function scheduleOwner(id: string): ScheduleRunsOf {
  return id === 'main:main' ? { kind: 'main' } : id.startsWith('durable:') ? { kind: 'hobkin', id: id.slice(8) } : { kind: 'run', id: id.slice(4) }
}

/** The native schedule history reader takes an exact owner, not a display name. Never keep shell lines or notes. */
export function inspectScheduleRuns(answer: unknown, id: string, active = true) {
  const rows = (answer as { schedules?: unknown } | null)?.schedules
  if (!Array.isArray(rows)) return null
  const schedules = readScheduleRuns(rows).map(row => ({ id: structured(row.id), does: row.does, runs: row.runs.map(run => ({ at: new Date(run.at).toISOString(), outcome: run.outcome, exitCode: run.exitCode, woke: run.woke, ...(run.startedAt ? { startedAt: new Date(run.startedAt).toISOString() } : {}) })) }))
  if (!active && !schedules.length) return null
  return { id, action: 'schedule-runs', ownerStatus: active ? 'active' : 'not-live-retained-history', schedules }
}
const safeLabel = (value: string) => value.length <= 1024 && !!value.trim() && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value)

/** Reuse the window's completed-turn manifest and exactly its offered choices; do not return reply/asked text. */
export function inspectTurnFiles(snapshot: Partial<WireSnapshot>, query: InspectQuery, conversation: HobkinConversation) {
  const durable = snapshot.hobkins?.find(row => `durable:${row.id}` === query.id)
  if (!durable || conversation?.hobkin.id !== durable.id || conversation.hobkin.turns !== durable.turns || conversation.hobkin.createdAt !== durable.createdAt || conversation.hobkin.state !== durable.state || conversation.hobkin.run !== durable.run) return null
  const n = query.turn ?? durable.turns
  const key = `hobkin:${durable.id}:${n}`
  const turn = conversation.turns.find(row => row.n === n && row.run === key)
  if (!turn || turn.status !== 'completed') return null
  const activity = (snapshot.jobActivity as Record<string, readonly ActivityEntry[]> | undefined)?.[key]
  const summary = taskFilesForTurn(turn, Array.isArray(activity) ? { [key]: { entries: activity, cwd: durable.cwd, seenAt: () => undefined } } : {})
  const suggestion = turn.from?.kind === 'user' && turn.reply ? projectSuggestion(turn.reply) : null
  const reply = suggestion && turn.reply ? turn.reply.slice(0, turn.reply.lastIndexOf('```hobkin-project')).trimEnd() : summary?.text ?? turn.reply
  const offered = durable.state === 'waiting' && durable.turns === n && reply ? replyOffers(reply, summary?.files.length ? summary.action : undefined) : null
  if (summary && (![summary.project, summary.branch].every(safeLabel) || summary.files.length > 256 || summary.files.some(file => !safeLabel(file.path) || file.from !== null && !safeLabel(file.from)))) return null
  const files = summary ? { project: summary.project, branch: summary.branch, action: summary.action, entries: summary.files } : null
  return { id: query.id, action: 'files', run: key, turn: n, currentTurn: durable.turns, files, offers: offered ? offered.options.map(label => ({ label, shipping: offered.shipping })) : [] }
}

function stepKind(row: ActivityEntry) {
  if (row.kind !== 'tool') return row.kind === 'assistant' ? 'assistant' : 'notice'
  if (row.name === AGENT_REPORT) return 'report'
  if (row.codemode) return 'codemode'
  if (row.experiment) return 'experiment'
  return familyOf(row.name)
}

/** A bounded metadata-only read. It never opens a session or interprets a transcript as commands. */
export function inspectAgent(snapshot: Partial<WireSnapshot>, query: InspectQuery, token: string, epoch: string, active = true) {
  const { id, action, before, turn } = query
  const durable = id.startsWith('durable:') ? snapshot.hobkins?.find(row => `durable:${row.id}` === id) : undefined
  const main = id === 'main:main'
  const key = main ? '#main' : durable ? `hobkin:${durable.id}:${turn ?? durable.turns}` : id.slice(4)
  if (action === 'schedule-list') {
    const schedules = readAgentSchedules(snapshot.agentSchedules)
    if (!schedules) return null
    const matched = schedules.filter(row => main ? row.owner?.kind === 'main' && row.owner.id === undefined : id.startsWith('durable:') ? row.owner?.kind === 'hobkin' && row.owner.id === id.slice(8) : row.owner?.kind === 'run' && row.owner.id === key).map(row => ({ id: structured(row.id), state: row.state, does: row.does, runs: row.runs, wakes: row.wakes, every: row.every, maxRuns: row.maxRuns, maxWakes: row.maxWakes, nextAt: row.nextAt && new Date(row.nextAt).toISOString(), until: row.until && new Date(row.until).toISOString(), ...(row.last ? { last: { at: new Date(row.last.at).toISOString(), outcome: row.last.outcome, exitCode: row.last.exitCode, woke: row.last.woke } } : {}) }))
    return active || matched.length ? {id,action,ownerStatus:active?'active':'not-live-retained-history',schedules:matched} : null
  }
  if (durable && (!durable.turns || (turn ?? durable.turns) > durable.turns)) return null
  const binding = { id, action, run: key, ...(durable ? { turn: turn ?? durable.turns, currentTurn: durable.turns } : {}) }
  if (action === 'children') {
    const children = main ? snapshot.mainChildren : snapshot.jobChildren && Object.hasOwn(snapshot.jobChildren, key) ? snapshot.jobChildren[key] : undefined
    const teams = teamsAgentsOf(snapshot.teamsAgents, [key]).filter(row => structured(row.key) && (!row.lifecycle || structured(row.lifecycle)))
      .map(row => ({ id: `teams:${row.id}`, state: row.state, lifecycle: row.lifecycle, group: row.group ? structured(row.group) : undefined, stepCount: Array.isArray(row.steps) ? row.steps.length : undefined, messageCount: Array.isArray(row.messages) ? row.messages.length : undefined, reportRecorded: Boolean(row.summary), startedAt: stamp(row.startedAt), endedAt: stamp(row.endedAt), controllable: Boolean(durable?.state === 'working' && durable.run === key && row.state === 'running' && row.lifecycle) }))
    if (!Array.isArray(children) && !teams.length) return null
    return { ...binding, teams, children: (children ?? []).map(row => ({ id: structured(row.id), parentId: structured(row.parentId), rootId: structured(row.rootId), state: ['queued','running','cancelling','unknown','completed','failed','cancelled','reported','stopped'].includes(row.state) ? row.state : 'unknown', startedAt: stamp(row.startedAt), endedAt: stamp(row.endedAt) })) }
  }
  const feeds = snapshot.jobActivity as Record<string, readonly ActivityEntry[]> | undefined
  const entries = main ? snapshot.mainActivity : feeds && Object.hasOwn(feeds, key) ? feeds[key] : undefined
  if (!Array.isArray(entries) || entries.some(row => !structured(row.id)) || new Set(entries.map(row => row.id)).size !== entries.length) return null
  const cursorFor = (row: ActivityEntry) => createHmac('sha256', token).update(JSON.stringify([epoch, id, key, durable?.createdAt, durable?.turns, row.id, row.at])).digest('hex')
  const end = before ? entries.findIndex(row => stamp(row.at) !== undefined && cursorFor(row) === before) : entries.length
  if (end < 0) return null
  const start = Math.max(0, end - MAX_PAGE)
  const first = entries[start]
  const cursor = start && first && stamp(first.at) !== undefined ? cursorFor(first) : null
  const job = snapshot.runs?.find(row => row.id === key)
  const current = !durable || (turn ?? durable.turns) === durable.turns
  const rawContext: AgentContext | null = currentContext(snapshot.contexts?.[key], current ? durable?.context ?? job?.context : job?.context)
  const context = rawContext && ['pi','claude','antigravity'].includes(rawContext.engine) && [rawContext.tokens,rawContext.window].every(n => n === null || stamp(n) !== undefined) && [true,false,null].includes(rawContext.auto) ? { engine:rawContext.engine,tokens:rawContext.tokens,window:rawContext.window,auto:rawContext.auto,compacting:rawContext.compacting === true,windowRemembered:rawContext.windowRemembered === true } : null
  const rawPulse = snapshot.pulses?.[key]
  const pulse = rawPulse && [rawPulse.startedAt,rawPulse.lastTokenAt,rawPulse.tokens].every(n => stamp(n) !== undefined) && ['working','thinking'].includes(rawPulse.phase) && ['up','down'].includes(rawPulse.direction) ? { startedAt:rawPulse.startedAt,lastTokenAt:rawPulse.lastTokenAt,tokens:rawPulse.tokens,phase:rawPulse.phase,direction:rawPulse.direction } : null
  const state = current ? main ? typeof snapshot.busy === 'boolean' ? snapshot.busy ? 'working' : 'waiting' : 'unknown' : durable?.state ?? job?.state ?? 'unknown' : 'retained-turn'
  return { ...binding, scope: 'retained-activity', state, context, pulse, steps: entries.slice(start, end).map(row => ({ id: row.id, kind: stepKind(row), at: stamp(row.at), state: ['running','completed','failed'].includes(row.state ?? '') ? row.state : undefined, parent: structured(row.parent) })), before: cursor, retainedMayBeClipped: entries.length >= FEED_STEPS, olderUnavailable: start > 0 && !cursor }
}
