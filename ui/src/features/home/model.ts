import { remindersOf, type ReminderOccurrence } from '#shared/protocol/reminders.ts'
import type { ConfiguredServer } from '#shared/integrations/types.ts'
import type { PendingQuestion } from '#shared/protocol/question.ts'
import type { FinishedChange, YoloState } from '#shared/protocol/work.ts'
import { isFinishedBranch, type WaitingRow } from '../actions/items.ts'
import { ownMark } from '../integrations/marks.ts'
import { outcomeWeek, sinceLastLook } from '../reports/briefing.ts'
import { kindOf, sourceOf, toneOf, triageOf } from '../reports/report.ts'
import { clockTime, timeOf, waited } from '../reports/time.ts'
import { readyCount, yoloSays } from '../settings/yolo.ts'
import { brokenModels, specFile } from '../proofs/proof-match.ts'
import type { CardFact, ConnectionTile, HomeCardFields, DayMark, HomeAction, HomeInput, HomeModel, HomeRow, HomeTarget, HomeTone, HomeYolo, NeedKind, NeedRow, StackCard } from './types.ts'
import { stripItems, thoughtsOf, TIPS } from './tips.ts'

type ScreenName = Extract<HomeTarget, { to: 'screen' }>['screen']

const screen = (name: ScreenName): HomeTarget => ({ to: 'screen', screen: name })
const open = (target: HomeTarget, label = 'Open'): HomeAction => ({ label, target })
const age = (at: number | null, now: number) => at === null ? null : `${waited(at, now)} ago`
const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`
const finishedChanges = (input: HomeInput) => input.work?.finished.flatMap(group => group.changes) ?? []

interface RowFields {
  id: string
  title: string
  detail: string | null
  tone: HomeTone
  target: HomeTarget
  aside?: string | null
  /** The verb on the row: where it goes. */
  label?: string
}

function row({ id, title, detail, tone, target, aside = null, label = 'Open' }: RowFields): HomeRow {
  return {
    id,
    title,
    detail,
    tone,
    aside,
    action: open(target, label),
  }
}

/** What a need row stands for, so its stack card can say more than the row does. */
interface Need {
  row: NeedRow
  at: number | null
  question?: PendingQuestion
  waiting?: WaitingRow
  change?: FinishedChange
  /** An integration's card for this row, and that integration's place among the contributions. */
  card?: { fields: HomeCardFields; integration: number }
  reminder?: ReminderOccurrence & { home: string }
}

function need(kind: NeedKind, fields: RowFields, source: Omit<Need, 'row'>): Need {
  return { row: { ...row(fields), kind }, ...source }
}

/**
 * Match merge decisions to the exact candidate they describe. A newer head gets its own review card.
 */
function changeOf(item: WaitingRow, changes: readonly FinishedChange[]): FinishedChange | undefined {
  const branch = item.item && isFinishedBranch(item.item) ? item.item.answerTo : null
  if (branch) {
    return changes.find(change => change.slug === branch.slug && change.item === branch.item && change.head === branch.head)
  }

  if (item.opens?.screen === 'work') {
    return changes.find(change =>
      item.id === `waiting:yours:${change.key}` || item.id === `waiting:branches:${change.key}`
    )
  }

  return undefined
}

/** Only host-owned open reminders/actions get personal priority; report text never creates one. */
function waitingTier(item: WaitingRow): -1 | 0 | 1 {
  if (item.branch || item.opens?.screen === 'reports') return 1
  if (item.item?.answerTo?.kind === 'reminder') return -1
  if (item.kind === 'yours' || item.item?.answerTo?.kind === 'action') return 0
  return 1
}

/** Where a waiting row is handled: its change in Review, its report, Work, or the item itself in Action Items. */
function waitingAction(item: WaitingRow, change: FinishedChange | undefined): HomeAction {
  if (change) return open({ to: 'review', change }, 'Review')
  if (item.opens?.screen === 'reports') return open({ to: 'report', id: item.opens.report }, 'Read')
  if (item.opens?.screen === 'work') return open(screen('work'), 'Open')
  const tier = waitingTier(item)
  const target: HomeTarget = { to: 'action', id: item.id }
  if (tier === -1) return open(target, 'Open reminder')
  if (tier === 0) return open(target, 'View action')
  return open(target, 'Decide')
}

function needsOf(input: HomeInput): Need[] {
  const needs: Need[] = []
  const { question } = input
  if (question) {
    needs.push(need('question', {
      id: `question:${question.id}`,
      title: question.question,
      detail: question.tldr ?? null,
      tone: 'accent',
      target: { to: 'question' },
      label: 'Reply',
    }, { at: timeOf(question.askedAt), question }))
  }

  const changes = finishedChanges(input)
  const covered = new Set<FinishedChange>()
  const waiting = input.waiting
    .filter(item => item.id !== question?.id)
    .toSorted((a, b) => (timeOf(a.at) ?? Infinity) - (timeOf(b.at) ?? Infinity))
  for (const item of waiting) {
    const change = changeOf(item, changes)
    if (item.item?.answerTo?.kind === 'merge' && !change) continue
    if (change) covered.add(change)

    const at = timeOf(item.at)
    const { target, label } = waitingAction(item, change)
    needs.push(need('decision', {
      id: `decision:${item.id}`,
      title: item.summary,
      detail: change?.project ?? item.from,
      tone: 'accent',
      target,
      aside: age(at, input.now),
      label,
    }, { at, waiting: item, change }))
  }

  for (const change of changes.filter(change => !covered.has(change))) {
    needs.push(need('review', {
      id: `review:${change.key}:${change.head ?? ''}`,
      title: change.title,
      detail: change.project,
      tone: 'info',
      target: { to: 'review', change },
      label: 'Review',
    }, { at: null, change }))
  }

  input.contributions.forEach((contribution, integration) => {
    for (const { row, card } of contribution.needs ?? []) {
      needs.push({
        row: { ...row, kind: 'integration' },
        at: null,
        card: { fields: card, integration },
      })
    }
  })

  for (const server of input.integrations?.servers.filter(server => server.state === 'sign-in') ?? []) {
    needs.push(need('connection', {
      id: `connection:${server.name}`,
      title: `Sign in to ${server.name}`,
      detail: 'Hobkin cannot use it until you sign in.',
      tone: 'warn',
      target: screen('integrations'),
      label: 'Sign in',
    }, { at: null }))
  }

  for (const project of input.work?.projects.filter(project => project.state === 'proposed') ?? []) {
    needs.push(need('proposal', {
      id: `proposal:${project.slug}`,
      title: project.name,
      detail: 'Proposed project',
      tone: 'info',
      target: screen('work'),
      label: 'See',
    }, { at: null }))
  }

  const reminders = remindersOf(input.reminders)
  for (const entry of reminders?.entries ?? []) {
    if (entry.status !== 'pending-confirmation' || Date.parse(entry.deliveredAt) > input.now
      || input.dismissed.has(`problem:${entry.id}`)
      || input.waiting.some(item => item.item?.answerTo?.kind === 'reminder' && item.item.answerTo.id === entry.id)) continue
    needs.push(need('decision', {
      id: `reminder:${entry.id}`, title: entry.title, detail: entry.next,
      tone: 'accent', target: { to: 'report', id: entry.id }, label: 'Supporting report',
    }, { at: Date.parse(entry.dueAt), reminder: { ...entry, home: reminders!.home } }))
  }
  return needs
}

const HOUR = 3_600_000
const WEEK = 7 * 24 * HOUR
interface ProblemReport {
  report: HomeInput['reports'][number]
  at: number
  critical: boolean
  triage: ReturnType<typeof triageOf>
}

function reportFacts(input: HomeInput) {
  const problems: ProblemReport[] = []
  const byProject = new Map<string, { count: number; critical: boolean }>()
  for (const report of input.reports) {
    if (input.read.has(report.id)) continue
    const at = timeOf(report.at)
    if (at === null || at > input.now || at < input.now - WEEK) continue
    const triage = triageOf(report)
    const tone = toneOf(report, triage)
    if (tone !== 'critical' && tone !== 'blocked') continue
    const critical = tone === 'critical'
    problems.push({ report, at, critical, triage })
    const slug = /^work\.(.+)\.[^.]+$/.exec(report.scheduleId ?? '')?.[1]
    if (!slug) continue
    const group = byProject.get(slug)
    if (group) {
      group.count++
      group.critical ||= critical
    } else byProject.set(slug, { count: 1, critical })
  }
  problems.sort((a, b) => b.at - a.at)
  return { problems, byProject, fresh: sinceLastLook(input.reports, input.read, input.attention) }
}

type ReportFacts = ReturnType<typeof reportFacts>

const forecasts = (input: HomeInput) =>
  input.routines
    .filter(facts =>
      facts.state !== 'off'
      && facts.routine.enabled
      && facts.next !== null
      && Number.isFinite(facts.next.at)
      && facts.next.at >= input.now
    )
    .toSorted((a, b) => a.next!.at - b.next!.at)

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)
const isCount = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 0
const HOST_DAY = /^\d{4}-\d{2}-\d{2}$/
/** Hobkin's `YYYY-MM-DD` as this window's `dayKey`, which does not pad: `2026-11-06` is `2026-11-6`. */
const hostDayKey = (day: string) => day.split('-').map(Number).join('-')

/** The days in `snapshot.wins.days` that Hobkin calls good, by `dayKey`. Null from an older host, which sends no days. */
function goodDaysOf(value: unknown): ReadonlySet<string> | null {
  if (!isRecord(value) || !Array.isArray(value.days)) return null

  const good = new Set<string>()
  for (const day of value.days) {
    if (isRecord(day) && day.good === true && typeof day.day === 'string' && HOST_DAY.test(day.day)) {
      good.add(hostDayKey(day.day))
    }
  }
  return good
}

/**
 * Today's wins from `snapshot.wins`. A day is good when work merged, or when it needed fewer decisions than the day
 * before once it is over: answered decisions never count. An older host judged today before it was over (no `soFar`),
 * or counted answered decisions into its streak (no `good`): there only merged work makes today good, and that streak
 * is not shown.
 */
function winsOf(value: unknown): HomeModel['week']['wins'] {
  if (!isRecord(value) || !isRecord(value.today)) return null
  const { today, streak } = value
  const { merged } = today
  if (!isCount(merged) || !isCount(streak)) return null

  const goodDayKeys = goodDaysOf(value)
  return {
    merged,
    good: 'soFar' in today ? today.good === true : merged > 0,
    streak: 'good' in today ? streak : null,
    goodDays: goodDayKeys ? goodDayKeys.size : null,
  }
}

/** The week's runs by day, with its good days marked, and today's wins. */
function weekOf(input: HomeInput): HomeModel['week'] {
  const wins = winsOf(input.wins)
  const goodDayKeys = wins && goodDaysOf(input.wins)
  const days = outcomeWeek(input.reports, input.now).map(day => ({
    ...day,
    // Today follows today's wins, so a host that names no good days still marks today once work merged.
    good: day.today ? wins?.good === true : goodDayKeys?.has(day.key) === true,
  }))

  return {
    days,
    completed: days.reduce((sum, day) => sum + day.completed, 0),
    unfinished: days.reduce((sum, day) => sum + day.failed + day.stopped, 0),
    wins,
  }
}

function problemsOf(input: HomeInput, problems: ProblemReport[]): HomeRow[] {
  const groups = new Map<string, { row: HomeRow; count: number }>()
  for (const { report, at, critical, triage } of problems) {
    const issue = (triage?.message ?? report.title).trim().replace(/\s+/g, ' ').toLowerCase()
    const key = JSON.stringify([report.scheduleId ?? '', issue, report.outcome])
    const existing = groups.get(key)
    if (existing) {
      existing.count += 1
      continue
    }

    groups.set(key, {
      count: 1,
      row: row({
        id: `problem:${report.id}`,
        title: triage?.message ?? report.title,
        detail: triage?.next ? `Next: ${triage.next}` : null,
        tone: critical ? 'bad' : 'warn',
        target: { to: 'report', id: report.id },
        aside: age(at, input.now),
        label: 'Read',
      }),
    })
  }

  const reports = [...groups.values()].map(({ row, count }) => ({
    ...row,
    aside: [count > 1 ? `×${count}` : '', row.aside].filter(Boolean).join(' · '),
  }))
  const heldRoutines = input.routines
    .filter(facts => facts.state === 'held')
    .map(facts => row({
      id: `held:${facts.routine.id}`,
      title: facts.routine.title,
      detail: facts.hold?.reason ?? 'Held',
      tone: 'warn',
      target: { to: 'routine', id: facts.routine.id },
      label: 'See',
    }))
  const failedServers = (input.integrations?.servers ?? [])
    .filter(server => server.state === 'failed')
    .map(server => row({
      id: `connection:${server.name}`,
      title: `${server.name} could not connect`,
      detail: server.error,
      tone: 'bad',
      target: screen('integrations'),
      label: 'See',
    }))
  // A TLA+ model Hobkin's latest run found broken on a project's default branch (050-tla-proofs).
  const models = brokenModels(input.work).map(({ project, fact }) => row({
    id: `model:${fact.run}`,
    title: 'A model broke on main',
    detail: `${project} · ${specFile(fact.spec)}${fact.why ? `: ${fact.why} breaks` : ''}`,
    tone: 'bad',
    target: { to: 'proof', id: fact.run },
    label: 'See',
  }))
  return [...models, ...reports, ...heldRoutines, ...failedServers]
}

function projectsOf(input: HomeInput, byProject: ReportFacts['byProject']): HomeRow[] {
  return (input.work?.projects ?? []).filter(project => project.state === 'chosen').map(project => {
    const problems = byProject.get(project.slug)
    const changes = finishedChanges(input).filter(change => change.slug === project.slug).length
    const detail = [
      problems ? plural(problems.count, 'problem') : '',
      changes ? `${plural(changes, 'change')} to review` : '',
      project.prs ? plural(project.prs, 'PR') : '',
      project.paused ? 'Paused' : '',
      project.lookError ?? '',
    ].filter(Boolean).join(' · ') || null
    let tone: HomeTone
    if (project.lookError || problems?.critical) {
      tone = 'bad'
    } else if (problems || project.paused) {
      tone = 'warn'
    } else if (changes) {
      tone = 'info'
    } else {
      tone = 'quiet'
    }

    return row({
      id: `project:${project.slug}`,
      title: project.name,
      detail,
      tone,
      target: { to: 'project', slug: project.slug },
      aside: project.priority,
    })
  })
}

type Standing = Pick<ConnectionTile, 'status' | 'tone'>

const SERVER: Record<ConfiguredServer['state'], Standing> = {
  connected: { status: 'Connected', tone: 'ok' },
  'sign-in': { status: 'Sign in', tone: 'warn' },
  failed: { status: 'Failed', tone: 'bad' },
  off: { status: 'Off', tone: 'quiet' },
  connecting: { status: 'Connecting', tone: 'info' },
}

function serverNote(server: ConfiguredServer): string | null {
  if (server.state === 'failed') return server.error
  if (server.state === 'connected' && server.tools.length) return plural(server.tools.length, 'tool')
  return null
}

/** The integrations' tiles first, in the order of their folders, then Pi's servers in the order of its file. */
function connectionsOf(input: HomeInput): HomeModel['connections'] {
  const tiles: ConnectionTile[] = []
  for (const { tile } of input.contributions) {
    if (tile) tiles.push(tile)
  }
  for (const server of input.integrations?.servers ?? []) {
    tiles.push({
      key: server.name,
      name: server.name,
      ...SERVER[server.state],
      note: serverNote(server),
      mark: ownMark(server.name),
      target: screen('integrations'),
    })
  }

  const count = (tone: HomeTone) => tiles.filter(tile => tile.tone === tone).length
  const connected = count('ok')
  const signIn = count('warn')
  const failing = count('bad')
  const summary = [
    connected ? `${connected} connected` : '',
    signIn ? `${signIn} ${signIn === 1 ? 'needs' : 'need'} sign-in` : '',
    failing ? `${failing} failing` : '',
  ].filter(Boolean).join(' · ') || null
  return {
    known: input.contributions.some(contribution => contribution.known) || input.integrations !== null,
    lift: input.contributions.reduce((sum, contribution) => sum + (contribution.lift ?? 0), 0),
    tiles,
    summary,
  }
}

/** What a finished change is, in a few facts the user weighs before reviewing it. */
function changeFacts(change: FinishedChange): CardFact[] {
  const facts: CardFact[] = []
  if (change.size) {
    facts.push({ label: 'Size', value: `${plural(change.size.lines, 'line')} · ${plural(change.size.files, 'file')}`, tone: 'quiet' })
  }
  if (change.grade) {
    facts.push({ label: 'Grade', value: change.grade, tone: 'quiet' })
  }
  if (change.safety) {
    const value = [change.safety.grade, change.safety.rating].filter(Boolean).join(' · ')
    facts.push({ label: 'Safety', value, tone: change.safety.stale ? 'warn' : 'quiet' })
  }
  if (change.behind > 0) {
    facts.push({ label: 'Behind', value: plural(change.behind, 'commit'), tone: 'warn' })
  }
  if (change.conflict) {
    facts.push({ label: 'Conflicts', value: 'Yes', tone: 'bad' })
  }
  return facts
}

type Choices = readonly { value: string; label: string }[] | undefined

const labelsOf = (choices: Choices) => (choices ?? []).map(choice => choice.label)
const pickOf = (choices: Choices, value: string | undefined) => choices?.find(choice => choice.value === value)?.label ?? null

/** Critical findings, due host reminders, real actions, then decisions, problems, catch-up, activity and the day. */
type Tier = -2 | -1 | 0 | 1 | 2 | 3 | 4 | 5

interface Candidate {
  tier: Tier
  at: number | null
  card: StackCard
  /** The stack keeps one card of each group: the card's kind, or for an integration's card that integration. */
  group?: string
}

/** The group of an integration's cards, by its place among the contributions. */
const integrationGroup = (at: number) => `integration:${at}`

type CardFields = Omit<StackCard, 'mood' | 'next' | 'facts' | 'choices' | 'pick' | 'why' | 'secondary'> & Partial<StackCard>

function candidate(tier: Tier, at: number | null, fields: CardFields, group?: string): Candidate {
  return {
    tier,
    at,
    group,
    card: {
      mood: tier === -2 || tier === 2 ? 'error' : tier <= 1 ? 'listening' : 'working',
      next: null,
      facts: [],
      choices: [],
      pick: null,
      why: null,
      secondary: null,
      ...fields,
    },
  }
}

const SEE_WORK = open(screen('work'), 'See in Work')

/** The card's verb for a waiting row that is not about a change, from the row's own verb. */
const WAITING_VERB: Record<string, string> = { Read: 'Read report', Open: 'See in Work', Decide: 'Decide' }

/** The cards for what waits on the user: the question, the Action Items and the finished changes. */
function needCard({ row, at, question, waiting, change, reminder }: Need, now: number): Candidate | null {
  const base = { id: row.id, tone: row.tone, title: row.title, detail: row.detail }
  const reason = at === null ? 'Waiting for you' : `Waiting ${waited(at, now)}`

  if (reminder) {
    const due = new Intl.DateTimeFormat(undefined, { timeZone: reminder.timezone, dateStyle: 'medium', timeStyle: 'short' }).format(new Date(reminder.dueAt))
    return candidate(-1, at, {
      ...base, kind: 'reminder', label: 'Reminder', reason: `Due ${due} · ${reminder.timezone}`,
      detail: 'Completion not confirmed. Reading the report does not mark this done.',
      next: reminder.next, reminder: { home: reminder.home, id: reminder.id },
      primary: open(row.action.target, 'Supporting report'),
    })
  }

  if (question) {
    return candidate(1, at, {
      ...base,
      kind: 'question',
      label: `Question · ${question.from}`,
      reason,
      choices: labelsOf(question.choices),
      pick: pickOf(question.choices, question.recommended),
      why: question.why ?? null,
      primary: open(row.action.target, 'Reply'),
    })
  }

  if (waiting) {
    const asked = waiting.question.question.trim()
    const words = waiting.changed ?? (asked && asked !== row.title ? asked : null)
    const tier = change ? 1 : waitingTier(waiting)
    let label = `Decision · ${waiting.from}`
    if (change) label = `Finished change · ${change.project}`
    else if (tier === -1) label = 'Reminder'
    else if (tier === 0) label = 'For you'

    return candidate(tier, at, {
      ...base,
      kind: 'decision',
      label,
      reason,
      detail: change ? change.about ?? change.reason ?? null : words,
      facts: change ? changeFacts(change) : [],
      choices: labelsOf(waiting.question.choices.length ? waiting.question.choices : change?.choices),
      pick: waiting.pick,
      why: waiting.item?.why ?? null,
      primary: open(row.action.target, change ? 'Review change' : WAITING_VERB[row.action.label] ?? row.action.label),
      secondary: change ? SEE_WORK : null,
    })
  }

  if (row.kind === 'review' && change) {
    return candidate(1, null, {
      ...base,
      kind: 'review',
      label: `Finished change · ${change.project}`,
      reason: 'Ready for your review',
      detail: change.about ?? change.reason ?? null,
      facts: changeFacts(change),
      choices: labelsOf(change.choices),
      primary: open(row.action.target, 'Review change'),
      secondary: SEE_WORK,
    })
  }

  return null
}

/** The stack's cards that do not come from the agents at work, in the order they are weighed: the agents' come in between. */
interface StackParts {
  needs: Candidate[]
  middle: Candidate[]
  last: Candidate[]
}

function stackParts(input: HomeInput, needs: Need[], { problems, fresh }: ReportFacts): StackParts {
  const needCards: Candidate[] = []
  for (const item of needs) {
    const card = needCard(item, input.now)
    if (card) needCards.push(card)
  }
  const candidates: Candidate[] = []
  for (const { card } of needs) {
    if (!card) continue
    candidates.push(candidate(1, null, { ...card.fields, kind: 'integration' }, integrationGroup(card.integration)))
  }

  for (const { report, at, critical, triage } of problems) {
    candidates.push(candidate(critical ? -2 : 2, at, {
      id: `problem:${report.id}`,
      kind: 'problem',
      label: `Problem · ${sourceOf(report)}`,
      reason: `New ${age(at, input.now)}`,
      tone: critical ? 'bad' : 'warn',
      title: triage?.message ?? report.title,
      detail: triage?.message && triage.message !== report.title ? report.title : null,
      next: triage?.next ?? null,
      primary: open({ to: 'report', id: report.id }, 'Read report'),
    }))
  }

  input.contributions.forEach((contribution, integration) => {
    for (const card of contribution.cards ?? []) {
      candidates.push(candidate(2, null, { ...card, kind: 'integration' }, integrationGroup(integration)))
    }
  })

  if (fresh && fresh.count >= 3 && input.now - fresh.since >= 2 * HOUR) {
    candidates.push(candidate(3, null, {
      id: `away:${fresh.since}`,
      kind: 'away',
      label: 'Catch-up',
      reason: `Away ${waited(fresh.since, input.now)}`,
      tone: 'info',
      title: `${fresh.count} reports since you looked`,
      detail: null,
      primary: open(fresh.openId ? { to: 'report', id: fresh.openId } : screen('reports'), 'Catch up'),
    }))
  }

  const held = input.routines.filter(facts => facts.state === 'held')
  const soon = forecasts(input).filter(facts => facts.next!.at - input.now <= 900_000 && facts.state !== 'held')
  for (const facts of [...held, ...soon]) {
    const isHeld = facts.state === 'held'
    candidates.push(candidate(4, null, {
      id: `upnext:${facts.routine.id}`,
      kind: 'upnext',
      label: isHeld ? 'Routine held' : 'Coming up',
      reason: isHeld ? 'Held' : `Starts at ${clockTime(facts.next!.at)}`,
      tone: isHeld ? 'warn' : 'info',
      title: facts.routine.title,
      detail: facts.hold?.reason ?? null,
      primary: open({ to: 'routine', id: facts.routine.id }, 'See routine'),
    }))
  }

  const last: Candidate[] = []
  const wins = winsOf(input.wins)
  if (new Date(input.now).getHours() >= 17 && wins?.good) {
    last.push(candidate(5, null, {
      id: 'today:wins',
      kind: 'today',
      label: 'Today',
      reason: 'Today',
      tone: 'ok',
      title: wins.merged ? `${wins.merged} merged` : 'A good day',
      detail: wins.streak !== null && wins.streak > 1 ? `${wins.streak}-day streak` : null,
      primary: open(screen('work'), 'See Work'),
    }))
  }
  return { needs: needCards, middle: candidates, last }
}

// Only one agent card survives the stack's one-per-kind rule. Questions outrank
// work, and ties keep the order of the running list.
function agentCard(agents: HomeInput['agents']): Candidate | null {
  const agent = agents.find(item => item.asks) ?? agents[0]
  if (!agent) return null
  if (agent.asks) return candidate(1, null, {
    id: `agent:${agent.id}`,
    kind: 'agent',
    label: `Agent asks · ${agent.project}`,
    reason: 'Waiting for you',
    tone: 'accent',
    title: agent.asks,
    detail: agent.title,
    choices: labelsOf(agent.choices),
    pick: pickOf(agent.choices, agent.recommended),
    why: agent.why ?? null,
    primary: open({ to: 'agent', id: agent.id }, 'Reply to agent'),
  })
  // A run that waits for its time (spec 053) says so, and what its row says of when.
  return candidate(4, null, {
    id: `agent:${agent.id}`,
    kind: 'agent',
    label: `${agent.waits ? 'Agent waits' : agent.idle ? 'Agent idle' : 'Agent at work'} · ${agent.project}`,
    reason: agent.waits ? 'Waiting' : agent.idle ? 'Idle' : 'Working now',
    tone: 'info',
    title: agent.title,
    detail: agent.doing,
    primary: open({ to: 'agent', id: agent.id }, 'Watch'),
  })
}

function stackOf({ needs, middle, last }: StackParts, agents: HomeInput['agents']): StackCard[] {
  const agent = agentCard(agents)
  const asking = agent?.tier === 1 ? [agent] : []
  const working = agent?.tier === 4 ? [agent] : []
  const candidates = [...needs, ...asking, ...middle, ...working, ...last]
  candidates.sort((a, b) => {
    if (a.tier !== b.tier) return a.tier - b.tier
    if (a.tier === -2 || a.tier === 2) return (b.at ?? -Infinity) - (a.at ?? -Infinity)
    if (a.tier <= 1) return (a.at ?? Infinity) - (b.at ?? Infinity)
    return 0
  })
  const seen = new Set<string>()
  return candidates.filter(({ card, group }) => {
    const shownOnce = group ?? card.kind
    if (seen.has(shownOnce)) return false
    seen.add(shownOnce)
    return true
  }).slice(0, 7).map(({ card }) => card)
}

function upcomingOf(input: HomeInput, start: number, end: number): HomeModel['upcoming'] {
  const marks: DayMark[] = []
  const observations = new Set<string>()
  const titles = new Map(input.routines.map(facts => [facts.routine.id, facts.routine.title]))
  const record = (source: string, at: number | null, outcome: string, title: string, target: HomeTarget) => {
    if (at === null || at < start || at >= end || at > input.now) return
    const key = JSON.stringify([source, at])
    if (observations.has(key)) return
    observations.add(key)
    marks.push({ at, state: outcome === 'failed' ? 'failed' : 'done', title: titles.get(source) ?? title, target })
  }
  for (const report of input.reports) {
    if (kindOf(report) === 'scheduled' && report.scheduleId) {
      record(report.scheduleId, timeOf(report.at), report.outcome, report.title, { to: 'report', id: report.id })
    }
  }
  for (const facts of input.routines) {
    const { id, title } = facts.routine
    if (facts.lastRun) record(id, timeOf(facts.lastRun.finishedAt), facts.lastRun.status, title, { to: 'routine', id })
  }
  const runs = marks.length
  const failed = marks.filter(mark => mark.state === 'failed').length
  const next = forecasts(input)
  for (const facts of next) {
    const { id, title } = facts.routine
    if (facts.next!.at < end) marks.push({ at: facts.next!.at, state: 'next', title, target: { to: 'routine', id } })
  }
  marks.sort((a, b) => a.at - b.at)
  return {
    rows: next.slice(0, 3).map(facts => row({
      id: `routine:${facts.routine.id}`,
      title: facts.routine.title,
      detail: facts.hold?.reason ?? null,
      tone: facts.state === 'held' ? 'warn' : 'quiet',
      target: { to: 'routine', id: facts.routine.id },
      aside: clockTime(facts.next!.at),
      label: 'See',
    })),
    day: { start, end, now: input.now, marks },
    summary: `${runs} ${runs === 1 ? 'run' : 'runs'}${failed ? ` · ${failed} failed` : ''}`,
  }
}

function runningOf(agents: HomeInput['agents'], work: HomeInput['work']): HomeModel['running'] {
  // Both stage layouts show four agents. The others still count and can lead the card stack.
  const rows = agents.slice(0, 4).map(agent => ({
    ...row({
      id: `agent:${agent.id}`,
      title: agent.title,
      detail: agent.asks ?? agent.doing,
      tone: agent.asks ? 'accent' : 'info',
      target: { to: 'agent', id: agent.id },
      aside: agent.project,
      label: agent.asks ? 'Reply' : 'Watch',
    }),
    face: { hue: agent.hue, mood: agent.mood, asking: Boolean(agent.asks) },
  }))
  const queue = (work?.queue ?? [])
    .filter(item => !item.skipped)
    .slice(0, 3)
    .map(item => row({
      id: `queue:${item.key}`,
      title: item.title,
      detail: [item.project, item.waiting ? `waits for ${item.waiting}` : ''].filter(Boolean).join(' · '),
      tone: item.picked ? 'accent' : 'quiet',
      target: screen('work'),
      aside: item.grade,
      label: 'See',
    }))
  const working = agents.filter(agent => agent.kind === 'work').length
  return {
    rows,
    more: agents.length - rows.length,
    held: work?.held ?? null,
    slots: work ? `${working} of ${work.agents} slots · ${work.queued} queued` : null,
    queue,
  }
}

/** Home counts only projects with their own switch on, even while they are getting ready. */
function yoloOf(yolo: YoloState | null | undefined): HomeYolo | null {
  if (!yolo) return null
  const projects = yolo.projects.filter(project => project.on === true)
  const ready = projects.filter(project => project.ready).length
  return {
    on: yolo.on,
    rate: yolo.rate,
    ready,
    summary: projects.length ? readyCount({ ...yolo, projects, ready }) : 'No projects have YOLO mode turned on',
    says: yoloSays(yolo),
    projects: projects.map(({ slug, name, ready, needs }) => ({
      slug,
      name,
      ready,
      note: ready ? 'Ready' : needs[0] ?? 'Getting ready',
    })),
  }
}

type Chips = HomeModel['header']['chips']

/** The header's chips that do not count the agents at work: the ones before that count, and the ones after it. */
function chipParts(input: HomeInput, yolo: HomeYolo | null): { first: Chips; rest: Chips } {
  const first: Chips = []
  const rest: Chips = []
  const next = forecasts(input)[0]
  if (yolo?.on) {
    const readiness = yolo.projects.length ? ` · ${yolo.ready} of ${yolo.projects.length} ready` : ''
    first.push({ tone: 'accent', label: `YOLO on${readiness}`, target: screen('yolo') })
  } else if (input.work?.yolo?.projects.length) {
    first.push({ tone: 'quiet', label: 'YOLO off', target: screen('yolo') })
  }
  if (next) {
    rest.push({ tone: 'quiet', label: `Next: ${next.routine.title} · ${clockTime(next.next!.at)}`, target: { to: 'routine', id: next.routine.id } })
  }
  if (input.work?.held) {
    rest.push({ tone: 'warn', label: 'Work held', target: screen('work') })
  }
  const held = input.routines.filter(facts => facts.state === 'held').length
  if (held) {
    rest.push({ tone: 'warn', label: `${plural(held, 'routine')} held`, target: screen('routines') })
  }
  return { first, rest }
}

/** The header's chips with the count of the agents at work between the two parts, when any work. One waiting for its time, or a living job idle between its turns, is not at work. */
function chipsOf({ first, rest }: { first: Chips; rest: Chips }, agents: HomeInput['agents']): Chips {
  const count = agents.filter(agent => !agent.waits && !agent.idle).length
  if (count === 0) return [...first, ...rest]
  const working: Chips[number] = { tone: 'info', label: `${count} working`, target: screen('work') }
  return [...first, working, ...rest]
}

/**
 * What Home draws apart from the agents at work, which change far more often than the rest: `homeParts` makes it from
 * everything but the agents, and `withAgents` adds them. Home's hook keeps the parts while only the agents change.
 */
export type HomeParts =
  | { idle: HomeModel }
  | {
      idle: null
      rest: Omit<HomeModel, 'header' | 'stack' | 'running'>
      header: Omit<HomeModel['header'], 'chips'>
      chips: { first: Chips; rest: Chips }
      stack: StackParts
      work: HomeInput['work']
      dismissed: ReadonlySet<string>
    }

export const homeModel = (input: HomeInput): HomeModel => withAgents(homeParts(input), input.agents)

/** Home's parts from everything it reads but the agents at work, which it leaves alone. */
export function homeParts(input: HomeInput): HomeParts {
  const day = new Date(input.now)
  const start = new Date(day.getFullYear(), day.getMonth(), day.getDate()).getTime()
  const end = new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1).getTime()
  if (!input.live) return { idle: {
    strip: [],
    header: { title: 'Home is not available yet', line: null, chips: [], mood: 'idle' },
    stack: [],
    needs: { rows: [], more: 0 },
    running: { rows: [], more: 0, held: null, slots: null, queue: [] },
    upcoming: { rows: [], day: { start, end, now: input.now, marks: [] }, summary: '' },
    problems: { rows: [], more: 0 },
    projects: { rows: [] },
    connections: { known: false, lift: 0, tiles: [], summary: null },
    week: { days: [], completed: 0, unfinished: 0, wins: null },
    yolo: null,
  } }

  // A dismissed id ("seen it / not now") is dropped wherever it would show: its need row, its problem row and its stack
  // card all carry the same id, so one dismissal quiets the thing across the whole dashboard. The item itself still
  // lives on its own screen, so nothing is lost.
  const kept = (id: string) => !input.dismissed.has(id)
  const priority = (need: Need) => need.reminder ? -1 : need.waiting && !need.change ? waitingTier(need.waiting) : 1
  const needs = needsOf(input).filter(need => kept(need.row.id)).toSorted((a, b) => {
    const band = priority(a) - priority(b)
    if (band !== 0) return band
    return priority(a) === -1 ? (a.at ?? Infinity) - (b.at ?? Infinity) : 0
  })
  const atLeast = input.contributions.some(contribution => contribution.more)
  const facts = reportFacts(input)
  const problems = problemsOf(input, facts.problems).filter(row => kept(row.id))
  const { fresh } = facts
  const yolo = yoloOf(input.work?.yolo)
  return {
    idle: null,
    header: {
      title: needs.length || atLeast
        ? `${atLeast ? 'At least ' : ''}${needs.length} ${needs.length === 1 ? 'thing needs' : 'things need'} you` : 'Nothing needs you',
      line: fresh?.count ? `${fresh.count} ${fresh.count === 1 ? 'report' : 'reports'} since you looked` : null,
      mood: needs.length ? 'listening' : problems.length ? 'focused' : 'idle',
    },
    chips: chipParts(input, yolo),
    stack: stackParts(input, needs, facts),
    work: input.work,
    dismissed: input.dismissed,
    rest: {
      // Tips and Hobkin's thoughts for the top strip: dismissed ones drop out here; the strip rotates a window over the rest.
      strip: stripItems(TIPS, thoughtsOf(input.thoughts), input.dismissed),
      needs: { rows: needs.slice(0, 5).map(need => need.row), more: Math.max(0, needs.length - 5) },
      upcoming: upcomingOf(input, start, end),
      problems: { rows: problems.slice(0, 4), more: Math.max(0, problems.length - 4) },
      projects: { rows: projectsOf(input, facts.byProject) },
      connections: connectionsOf(input),
      week: weekOf(input),
      yolo,
    },
  }
}

/** Home's model: its parts with the agents at work, which make its running rows, their stack cards and a chip. */
export function withAgents(parts: HomeParts, agents: HomeInput['agents']): HomeModel {
  if (parts.idle) return parts.idle
  const { rest, header, dismissed } = parts
  const kept = (id: string) => !dismissed.has(id)
  return {
    strip: rest.strip,
    header: { title: header.title, line: header.line, chips: chipsOf(parts.chips, agents), mood: header.mood },
    stack: stackOf(parts.stack, agents).filter(card => kept(card.id)),
    needs: rest.needs,
    running: runningOf(agents, parts.work),
    upcoming: rest.upcoming,
    problems: rest.problems,
    projects: rest.projects,
    connections: rest.connections,
    week: rest.week,
    yolo: rest.yolo,
  }
}
