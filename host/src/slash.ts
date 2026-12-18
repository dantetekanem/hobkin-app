import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { HobkinApplication } from 'hobkin/src/cli/application.mjs'
import type { SlashAgent, SlashCommand, SlashOutcome } from '#shared/protocol/slash.ts'
import type { RunSummary } from '#shared/protocol/snapshot.ts'
import { claudeModelOf, CLAUDE_LEVELS } from '#shared/tiers/claude-code.ts'
import type { AntigravityCommand } from './antigravity/commands.ts'
import type { ClaudeCommand, ShowRequest } from './claude-code/commands.ts'
import { Unavailable } from './commands.ts'

/**
 * The slash commands of the message input: hobkin's own, and the ones Pi offers for the main session, or on an
 * agent's page for that agent's own session. Each run is counted in the home, so the list can put the most used first.
 */

/** hobkin's own commands and their one line each. */
const HOBKIN_COMMANDS: readonly [name: string, description: string][] = [
  ['/help', 'what hobkin can do'],
  ['/setup', 'get hobkin ready'],
  ['/clear', 'hide visible chat'],
  ['/reset', 'start a fresh main context'],
  ['/navigate', 'teach me how to navigate'],
  ['/work', 'work with agents on projects'],
  ['/learning', 'learn from outcomes'],
  ['/feedback', 'report a bug or an idea (not built yet)'],
]

const HOBKIN_COMMAND_NAMES = new Set(HOBKIN_COMMANDS.map(([name]) => name))

// What /setup sends to hobkin, and what /learning says as it turns learning on or off.
const SETUP_REQUEST = 'Help me set up hobkin.'
const LEARNING_ON = 'Learning on. Every agent now gets what past outcomes taught. Run hobkin learning to see it.'
const LEARNING_OFF = 'Learning off. Nothing is judged, and agents get nothing.'

let cachedHelpGuide: string | undefined

/** hobkin's help (`src/prompts/help.md`), without the command the app answers Unavailable for, and with the one it adds. */
export const helpGuide = () => {
  if (cachedHelpGuide !== undefined) return cachedHelpGuide
  const guide = readFileSync(fileURLToPath(import.meta.resolve('hobkin/src/prompts/help.md')), 'utf8')
    .trim()
    .split('\n')
    .filter((line) => !/^- `\/feedback`/.test(line))
    .flatMap((line) => (line.startsWith('- `/reset`') ? [line, '- `/navigate` teaches you how to get around with the keyboard'] : [line]))
    .join('\n')
  cachedHelpGuide = guide
  return guide
}

interface PiCommand {
  name?: unknown
  invocationName?: unknown
  description?: unknown
  /** As `get_commands` says it: `extension`, `prompt` or `skill`. */
  source?: unknown
}

/** A command Pi offers a session, with its slash, and whether it runs as an extension's code or becomes a message. */
interface Offered {
  name: string
  description: string
  extension: boolean
}

/** The main session as far as its commands go. An in-process session and one behind a launcher answer differently. */
interface CommandSource {
  child?: { request(type: 'get_commands'): Promise<{ commands?: PiCommand[] }> }
  extensionRunner?: { getRegisteredCommands?(): PiCommand[] }
  promptTemplates?: PiCommand[]
  resourceLoader?: { getSkills?(): { skills?: PiCommand[] } }
}

/** A durable hobkin as hobkin's state keeps it, as far as its commands go. */
interface HobkinRecord {
  cwd?: string
  engine?: { kind?: string; model?: string; effort?: string }
  state?: string
  run?: string | null
  /** The Claude session its turns continue, once one started it. */
  engineSession?: string
}

/**
 * What hobkin offers for an agent's own session, by run or by durable hobkin. Each is absent in a runtime from before
 * agents' commands, and the runner's `message_check` is how words reach a working run.
 */
/** hobkin's state as far as an agent's commands go: its durable hobkins, and the harness id of each run. */
interface RuntimeState {
  hobkins?: Record<string, HobkinRecord>
  runs?: Record<string, { harnessId?: unknown }>
}

interface AgentSessions {
  runtime?: {
    runCommands?(runId: string): Promise<PiCommand[]>
    state?(): Promise<RuntimeState>
  }
  runner: { messageCheck(request: { scheduleId: string; runId: string; message: string }): Promise<{ status?: string } | null> }
  hobkins?: {
    commands?(id: string): Promise<PiCommand[]>
    read(id: string): Promise<{ hobkin: { state: string } }>
    say(id: string, args: { text: string }): Promise<{ started: boolean; run: string }>
  }
}

/** A command's one line: the first line of what Pi says it does, or plain words when it says nothing. */
function firstLine(description: unknown, none = 'a Pi command'): string {
  if (typeof description !== 'string' || !description.trim()) return none
  const [line = ''] = description.trim().split('\n', 1)
  return line.slice(0, 120)
}

/** Pi's listing as the input shows it: each with its slash and its first line. */
function offered(listed: readonly PiCommand[]): Offered[] {
  return listed
    .filter(({ name }) => typeof name === 'string' && name.length > 0)
    .map(({ name, description, source }) => ({
      name: `/${String(name)}`,
      description: firstLine(description),
      extension: source === 'extension',
    }))
}

/** What Pi offers for this session: extension commands, prompt templates and skills, as its own `get_commands` lists them. */
async function piCommands(main: CommandSource | null | undefined): Promise<Offered[]> {
  if (!main) return []
  try {
    const listed = main.child
      ? ((await main.child.request('get_commands')).commands ?? [])
      : [
          ...(main.extensionRunner?.getRegisteredCommands?.() ?? []).map(({ invocationName, description }) => ({ name: invocationName, description, source: 'extension' })),
          ...(main.promptTemplates ?? []),
          ...(main.resourceLoader?.getSkills?.().skills ?? []).map(({ name, description }) => ({ name: `skill:${String(name)}`, description })),
        ]
    return offered(listed)
  } catch {
    // The list is a convenience. A session that cannot say what it offers still takes messages.
    return []
  }
}

/** What Pi offers an agent's own session, or none while no process holds it. */
async function agentCommands(app: AgentSessions | null, agent: SlashAgent): Promise<Offered[]> {
  try {
    const listed = 'run' in agent ? await app?.runtime?.runCommands?.(agent.run) : await app?.hobkins?.commands?.(agent.hobkin)
    return offered(listed ?? [])
  } catch {
    // A run that is not working, or a hobkin between processes, offers nothing now. Its page still takes messages.
    return []
  }
}

/** The agent a command's arguments name, or none for the main chat's. */
export function slashAgent({ run, hobkin }: { run?: string; hobkin?: string }): SlashAgent | undefined {
  if (run !== undefined) return { run }
  if (hobkin !== undefined) return { hobkin }
  return undefined
}

/** Claude Code's own commands for a folder, and its answer to an info command (`claude-code/commands.ts`). */
export interface ClaudeCommandSource {
  list(cwd: string): Promise<ClaudeCommand[]>
  show(request: ShowRequest): Promise<string>
}

/** Antigravity CLI's own commands for a folder, and its direct answer to `/usage` (`antigravity/commands.ts`). */
export interface AntigravityCommandSource {
  list(cwd: string): Promise<AntigravityCommand[]>
  show(name: string): Promise<string>
}

/** An agent on Claude Code as its commands need it: its folder, its Claude session and what it runs on. */
type ClaudeAgent = Omit<ShowRequest, 'name' | 'args'>

/**
 * What an agent runs on, as its commands go: Pi, Claude Code, or Antigravity CLI.
 */
type AgentOn =
  | { engine: 'pi' }
  | { engine: 'claude'; agent: ClaudeAgent | null }
  | { engine: 'antigravity'; cwd: string | null }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const sessionOf = (value: unknown): string | null => (typeof value === 'string' && UUID.test(value) ? value : null)
// A run on Claude Code records the tier's level it was given, which Claude Code maps to its own; only its own are passed.
const claudeLevel = (effort: unknown): string | null => (CLAUDE_LEVELS.includes(effort as never) ? (effort as string) : null)

export interface SlashOptions {
  /** The home the counts are kept in. */
  root: string
  /** Hides the messages on screen for good, as `/clear` does. hobkin's own conversation keeps them. */
  clear: () => Promise<void>
  /** hobkin's runs as its snapshot lists them now, for the schedule a working run takes messages by. */
  runs?: () => readonly RunSummary[]
  /** Claude Code's commands, for an agent on Claude Code (079-claude-code-commands). Without it such an agent lists none. */
  claude?: ClaudeCommandSource
  /** Whether the host sent this run to Claude Code (`ClaudeRuns`). */
  onClaudeCode?: (run: RunSummary) => boolean
  /** Antigravity CLI's commands, for an agent on Antigravity (`092-antigravity-cli`). */
  antigravity?: AntigravityCommandSource
  /** Whether the host sent this run to Antigravity CLI (`AntigravityRuns`). */
  onAntigravity?: (run: RunSummary) => boolean
}

export class SlashCommands {
  private readonly options: SlashOptions
  private readonly file: string
  private counts: Record<string, number>

  constructor(options: SlashOptions) {
    this.options = options
    this.file = join(options.root, 'client', 'slash-counts.json')
    this.counts = this.read()
  }

  private read(): Record<string, number> {
    try {
      const saved = JSON.parse(readFileSync(this.file, 'utf8')) as { version?: number; counts?: Record<string, unknown> }
      if (saved.version !== 1) return {}
      return Object.fromEntries(Object.entries(saved.counts ?? {}).filter((entry): entry is [string, number] => Number.isInteger(entry[1]) && (entry[1] as number) > 0))
    } catch {
      // No file yet, or one that cannot be read: the counts start over, and nothing else depends on them.
      return {}
    }
  }

  private count(name: string): void {
    this.counts = { ...this.counts, [name]: (this.counts[name] ?? 0) + 1 }
    mkdirSync(join(this.options.root, 'client'), { recursive: true, mode: 0o700 })
    const draft = `${this.file}.${process.pid}.tmp`
    writeFileSync(draft, `${JSON.stringify({ version: 1, counts: this.counts })}\n`, { mode: 0o600 })
    renameSync(draft, this.file)
  }

  /** Pi's commands by name, each with how often it was run, leaving out the names hobkin's own take. */
  private piRows(offers: readonly Offered[], taken: ReadonlySet<string> = new Set()): SlashCommand[] {
    return offers
      .filter(({ name }) => !taken.has(name))
      .toSorted((left, right) => left.name.localeCompare(right.name))
      .map(({ name, description }): SlashCommand => ({ name, description, source: 'pi', count: this.counts[name] ?? 0 }))
  }

  /**
   * Every command the input can run now, with how often each was run. hobkin's come first, then Pi's by name. An agent's
   * page lists what Pi offers that agent's own session; hobkin's own are the main chat's.
   */
  async list(app: HobkinApplication | null, agent?: SlashAgent): Promise<SlashCommand[]> {
    if (agent) {
      const sessions = app as AgentSessions | null
      const on = await this.agentOn(sessions, agent)
      if (on.engine === 'pi') return this.piRows(await agentCommands(sessions, agent))
      if (on.engine === 'antigravity') return on.cwd ? this.antigravityRows(await this.antigravityOffers(on.cwd)) : []
      return on.agent ? this.claudeRows(await this.claudeOffers(on.agent.cwd)) : []
    }

    const own = HOBKIN_COMMANDS.map(([name, description]): SlashCommand => ({ name, description, source: 'hobkin', count: this.counts[name] ?? 0 }))
    const pi = this.piRows(await piCommands(app?.runtime.main as CommandSource | undefined), HOBKIN_COMMAND_NAMES)
    return [...own, ...pi]
  }

  /** Runs a command the way the terminal app does, in the main chat or in an agent's own session, and counts it once it ran. */
  async run(app: HobkinApplication, name: string, args: string, agent?: SlashAgent): Promise<SlashOutcome> {
    if (agent) {
      const sessions = app as unknown as AgentSessions
      const on = await this.agentOn(sessions, agent)
      if (on.engine === 'pi') return this.runForAgent(sessions, agent, name, args)
      if (on.engine === 'antigravity') {
        if (!on.cwd) throw Error(`There is no command ${name}.`)
        return this.runForAntigravity(sessions, agent, on.cwd, name, args)
      }
      if (!on.agent) throw Error(`There is no command ${name}.`)
      return this.runForClaude(sessions, agent, on.agent, name, args)
    }

    if (HOBKIN_COMMAND_NAMES.has(name)) {
      const outcome = await this.runOwn(app, name)
      this.count(name)
      return outcome
    }

    const offered = await piCommands(app?.runtime.main as CommandSource | undefined)
    if (!offered.some((listed) => listed.name === name)) throw Error(`There is no command ${name}.`)

    const outcome = await this.runPi(app, name, args)
    this.count(name)
    return outcome
  }

  /** What the agent a command is for runs on (079-claude-code-commands): a run the host sent to Claude Code, or a durable hobkin's engine. */
  private async agentOn(app: AgentSessions | null, agent: SlashAgent): Promise<AgentOn> {
    return 'run' in agent ? this.runOn(agent.run) : this.hobkinOn(app, agent.hobkin)
  }

  /** A run the host sent to Claude Code, with its folder, its session by its harness id, and what it runs on. */
  private runOn(runId: string): AgentOn {
    const run = this.options.runs?.().find(({ id }) => id === runId)
    if (!run) return { engine: 'pi' }
    if (this.options.onAntigravity?.(run)) {
      if (!this.options.antigravity || typeof run.cwd !== 'string') return { engine: 'antigravity', cwd: null }
      return { engine: 'antigravity', cwd: run.cwd }
    }
    if (!this.options.onClaudeCode?.(run)) return { engine: 'pi' }
    if (!this.options.claude || typeof run.cwd !== 'string') return { engine: 'claude', agent: null }

    const { harnessId } = run as RunSummary & { harnessId?: unknown }
    const agent: ClaudeAgent = {
      cwd: run.cwd,
      session: sessionOf(harnessId),
      model: claudeModelOf(run.model ?? null),
      effort: claudeLevel(run.effort),
    }
    return { engine: 'claude', agent }
  }

  /**
   * A durable hobkin on Claude Code or Antigravity, with its folder, the session its turns continue and what it chose.
   */
  private async hobkinOn(app: AgentSessions | null, id: string): Promise<AgentOn> {
    let state: RuntimeState | undefined
    try {
      state = await app?.runtime?.state?.()
    } catch {
      return { engine: 'pi' }
    }

    const record = state?.hobkins?.[id]
    if (!record || record.state === 'ended') return { engine: 'pi' }
    if (record.engine?.kind === 'antigravity') {
      if (!this.options.antigravity || typeof record.cwd !== 'string') return { engine: 'antigravity', cwd: null }
      return { engine: 'antigravity', cwd: record.cwd }
    }
    if (record.engine?.kind !== 'claude') return { engine: 'pi' }
    if (!this.options.claude || typeof record.cwd !== 'string') return { engine: 'claude', agent: null }

    const turn = record.state === 'working' && record.run ? state?.runs?.[record.run] : undefined
    const agent: ClaudeAgent = {
      cwd: record.cwd,
      session: sessionOf(record.engineSession) ?? sessionOf(turn?.harnessId),
      model: record.engine.model ?? null,
      effort: record.engine.effort ?? null,
    }
    return { engine: 'claude', agent }
  }

  private async antigravityOffers(cwd: string): Promise<AntigravityCommand[]> {
    try {
      return (await this.options.antigravity?.list(cwd)) ?? []
    } catch {
      return []
    }
  }

  private antigravityRows(offers: readonly AntigravityCommand[]): SlashCommand[] {
    return offers
      .map(({ name, description }): SlashCommand => ({
        name: `/${name}`,
        description: firstLine(description, 'an Antigravity command'),
        source: 'antigravity',
        count: this.counts[`/${name}`] ?? 0,
      }))
      .toSorted((left, right) => left.name.localeCompare(right.name))
  }

  private async runForAntigravity(app: AgentSessions, agent: SlashAgent, cwd: string, name: string, args: string): Promise<SlashOutcome> {
    const source = this.options.antigravity
    const command = (await this.antigravityOffers(cwd)).find((listed) => `/${listed.name}` === name)
    if (!source || !command) throw Error(`There is no command ${name}.`)

    if (command.way === 'shown') {
      const shown = await source.show(command.name).catch((error: unknown) => {
        throw error instanceof Error ? new Unavailable(error.message) : error
      })
      this.count(name)
      return { shown }
    }

    const text = args ? `${name} ${args}` : name
    const offer: Offered = { name, description: command.description, extension: false }
    const sent = 'hobkin' in agent
      ? await this.sayToHobkin(app, agent.hobkin, offer, text)
      : await this.sayToRun(app, agent.run, text)
    this.count(name)
    return { sent }
  }

  /** Claude Code's commands for a folder, or none when it cannot say: the page still takes messages. */
  private async claudeOffers(cwd: string): Promise<ClaudeCommand[]> {
    try {
      return (await this.options.claude?.list(cwd)) ?? []
    } catch {
      return []
    }
  }

  /** Claude Code's commands by name, each with its first line and how often it was run. */
  private claudeRows(offers: readonly ClaudeCommand[]): SlashCommand[] {
    return offers
      .map(({ name, description }): SlashCommand => ({ name: `/${name}`, description: firstLine(description, 'a Claude Code command'), source: 'claude', count: this.counts[`/${name}`] ?? 0 }))
      .toSorted((left, right) => left.name.localeCompare(right.name))
  }

  /**
   * One of Claude Code's commands for an agent on Claude Code. An info command shows Claude Code's own answer, from a
   * process of its own, and no turn starts. Any other goes to the agent as its message, as a Pi template does.
   */
  private async runForClaude(app: AgentSessions, agent: SlashAgent, claude: ClaudeAgent, name: string, args: string): Promise<SlashOutcome> {
    const source = this.options.claude
    const command = (await this.claudeOffers(claude.cwd)).find((listed) => `/${listed.name}` === name)
    if (!source || !command) throw Error(`There is no command ${name}.`)

    if (command.way === 'shown') {
      const shown = await source.show({ ...claude, name: command.name, args }).catch((error: unknown) => {
        // Claude Code's refusals and the reasons it did not answer are plain sentences, told as the command's reason.
        throw error instanceof Error ? new Unavailable(error.message) : error
      })
      this.count(name)
      return { shown }
    }

    const text = args ? `${name} ${args}` : name
    const offer: Offered = { name, description: command.description, extension: false }
    const sent = 'hobkin' in agent
      ? await this.sayToHobkin(app, agent.hobkin, offer, text)
      : await this.sayToRun(app, agent.run, text)
    this.count(name)
    return { sent }
  }

  /**
   * An agent's command goes to its session as typed, without a note's mark ahead of it, so Pi runs it there as the
   * terminal would: an extension command runs, and a template or skill becomes the message it expands to.
   */
  private async runForAgent(app: AgentSessions, agent: SlashAgent, name: string, args: string): Promise<SlashOutcome> {
    const command = (await agentCommands(app, agent)).find((listed) => listed.name === name)
    if (!command) throw Error(`There is no command ${name}.`)

    const text = args ? `${name} ${args}` : name
    const sent = 'hobkin' in agent ? await this.sayToHobkin(app, agent.hobkin, command, text) : await this.sayToRun(app, agent.run, text)
    this.count(name)
    return command.extension ? { said: `Ran ${name}.` } : { sent }
  }

  /**
   * A durable hobkin takes the command as its own words, which start its next turn while it waits. Its process is gone
   * between turns, so an extension command waits for a turn to run in.
   */
  private async sayToHobkin(app: AgentSessions, id: string, command: Offered, text: string): Promise<{ run: string; started: boolean }> {
    const hobkins = app.hobkins
    if (!hobkins) throw new Unavailable('This hobkin cannot run an agent\'s commands yet. Restart the app to load it.')
    try {
      if (command.extension) {
        const { state } = (await hobkins.read(id)).hobkin
        if (state !== 'working') throw new Unavailable(`It runs ${command.name} only while it works.`)
      }
      const said = await hobkins.say(id, { text })
      return { run: said.run, started: said.started }
    } catch (error) {
      // hobkin's refusals are plain sentences, told as the command's reason.
      throw error instanceof Unavailable || !(error instanceof Error) ? error : new Unavailable(error.message)
    }
  }

  /** A working run hears the command through `message_check`, by the schedule it takes messages on. */
  private async sayToRun(app: AgentSessions, runId: string, text: string): Promise<{ run: string; started: boolean }> {
    const run = this.options.runs?.().find(({ id }) => id === runId)
    const scheduleId = run?.state === 'running' ? run.scheduleId : undefined
    if (!scheduleId) throw new Unavailable('It is not working, so nothing was sent.')
    try {
      await app.runner.messageCheck({ scheduleId, runId, message: text })
    } catch (error) {
      throw error instanceof Error && 'notQueued' in error ? new Unavailable(error.message) : error
    }
    return { run: runId, started: false }
  }

  /** Pi runs its own commands when it is given their text. It goes in without hobkin's notes ahead of it, which would hide the slash. */
  private async runPi(app: HobkinApplication, name: string, args: string): Promise<SlashOutcome> {
    await app.runtime.send(args ? `${name} ${args}` : name)
    return {}
  }

  private async runOwn(app: HobkinApplication, name: string): Promise<SlashOutcome> {
    switch (name) {
      case '/help':
        return { shown: helpGuide() }
      case '/setup':
        await app.send(SETUP_REQUEST)
        return {}
      case '/clear':
        await this.options.clear()
        return { said: 'Visible chat cleared. Context and history are kept.' }
      case '/reset':
        await app.reset()
        return { said: 'Main context reset.' }
      case '/learning':
        return { said: (await app.toggleLearning()).enabled ? LEARNING_ON : LEARNING_OFF }
      case '/work':
        // The app opens its Work screen itself. The host only counts the run.
        return {}
      default:
        // Feedback leaves this machine on a yes, so it waits for its own screen.
        throw new Unavailable('Sending feedback from the app is not built yet.')
    }
  }
}
