/**
 * The models the change review asks (spec 032). A review uses two: the Reviewer, which reviews and reorganizes the
 * map in one call, with high thinking; and Quick, for its blind check. Each runs on the tier the user named for it in
 * Settings, the high tier and the fast tier until they do. Each is one question in a Pi session
 * of its own, with no tools: it reads no file, runs nothing and changes nothing. Whatever it answers is checked by the
 * change review before anyone sees it. When the home names a launcher, which gives Pi its credentials, each question
 * is one run of the launcher's Pi instead, as hobkin's own jobs without tools run.
 *
 * A large change is also read by scouts before the Reviewer (spec 086): one session per area on the mid tier, each with
 * three read-only tools held inside the review's checkout and a budget of file reads. A scout writes nothing, runs no
 * shell and reaches no network, and is asked only of Pi in this process, never through a launcher.
 */
import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { access, constants, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { promisify } from 'node:util'
import { scrubText } from '#shared/integrations/redact.ts'
import type { PiModelRuntime } from '../pi.ts'
import { DEFAULT_REVIEW_TIERS, TIER_IDS, type ReviewRole, type TierId } from '#shared/tiers/tiers.ts'
import { runProgram } from '../../../packages/change-review/src/git.ts'
import { SCOUT_READS } from '../../../packages/change-review/src/scouts.ts'
import type { ModelRunner } from '../../../packages/change-review/src/types.ts'
import { loadPiCodingAgent } from '../pi.ts'
import { tokensOf, type CallTokens, type CallUsage } from './usage.ts'

/** A model and how hard it thinks, as hobkin's tiers store them (`017-model-tiers`), with where it came from: the tier itself, or the setting that tier follows while it has no model of its own. */
export interface TierChoice {
  tier: TierId | 'main' | 'background'
  model: string
  effort: string
}

/** Building a review is careful reading, so it thinks hard whatever effort the tier names. */
export const REVIEW_EFFORT = 'high'

/** hobkin's config.json, as far as a review reads it. */
interface TiersConfig {
  main?: { model?: string | null; effort?: string }
  background?: { harness?: string; model?: string | null; effort?: string }
  tiers?: Partial<Record<string, { model?: string; effort?: string } | null>>
  review?: Partial<Record<ReviewRole, string>>
  /** The command that starts Pi with the user's credentials, as hobkin's config names it. */
  launcher?: { command: string[]; env?: Record<string, string>; managedExtensions?: boolean }
}

const readConfig = (root: string): TiersConfig | null => {
  try {
    return JSON.parse(readFileSync(join(root, 'config.json'), 'utf8')) as TiersConfig
  } catch {
    // No config, or one that cannot be read: no tier.
    return null
  }
}

/**
 * What a review role runs on: the tier the user named for it in hobkin's config.json (`review`), else its default,
 * read the way hobkin reads a tier (`src/cli/tiers.mjs` there). A tier with a model of its own runs on it. One
 * without follows the chat model, and `fast` follows the checks model, never another tier that happens to be set.
 * Null when nothing names a model.
 */
function roleTier(root: string, role: ReviewRole): (TierChoice & { own: boolean }) | null {
  const config = readConfig(root)
  if (!config) return null
  const named = config.review?.[role]
  return tierOf(config, (TIER_IDS as readonly string[]).includes(named ?? '') ? (named as TierId) : DEFAULT_REVIEW_TIERS[role])
}

/** What one tier runs on, by the rule `roleTier` says. Null when nothing names a model. */
function tierOf(config: TiersConfig, tier: TierId): (TierChoice & { own: boolean }) | null {
  const own = config.tiers?.[tier]
  if (own?.model) return { tier, model: own.model, effort: own.effort ?? 'medium', own: true }
  const checks = config.background
  if (tier === 'fast' && checks?.model && (checks.harness ?? 'pi') === 'pi') return { tier: 'background', model: checks.model, effort: checks.effort ?? 'low', own: false }
  if (config.main?.model) return { tier: 'main', model: config.main.model, effort: config.main.effort ?? 'medium', own: false }
  return null
}

/**
 * The Reviewer: what a review is built on. The tier the user named for it, `high` until they do, always with high
 * thinking: a review that rates a change wrongly costs more than the model that reads it. Null when nothing names a model.
 */
export function reviewTier(root: string): TierChoice | null {
  const found = roleTier(root, 'reviewer')
  return found ? { tier: found.tier, model: found.model, effort: REVIEW_EFFORT } : null
}

/** The thinking levels Quick keeps as its tier names them: a tier set to think harder runs it at low. */
const CHECKER_EFFORTS: readonly string[] = ['off', 'minimal', 'low']

/**
 * Quick: what the change review's blind check runs on (spec 032). The tier the user named for it, `fast` until they
 * do, at that tier's own thinking up to low; on the chat model, when that is all there is, at low. It sees only the
 * story and its units, with no tools, so a small model is the point: it reads what the reviewer would read. Null when
 * nothing names a model.
 */
export function checkerTier(root: string): TierChoice | null {
  const found = roleTier(root, 'quick')
  return found ? upToLow(found) : null
}

/** A tier at its own thinking up to low, or at low on the chat model, the way Quick runs it. */
function upToLow(found: TierChoice & { own: boolean }): TierChoice {
  const own = found.own || found.tier === 'background'
  return { tier: found.tier, model: found.model, effort: own && CHECKER_EFFORTS.includes(found.effort) ? found.effort : 'low' }
}

/**
 * Fast: what an integration's short questions run on (093-reply-glosses), such as which words of a reply to show in
 * French. Always the fast tier, read the way `roleTier` reads a tier, at its thinking up to low as Quick runs it, so a
 * reply waits seconds. No review role moves it. Null when nothing names a model.
 */
export function fastTier(root: string): TierChoice | null {
  const config = readConfig(root)
  const found = config && tierOf(config, 'fast')
  return found ? upToLow(found) : null
}

/**
 * Scouts: what reads the areas of a large change before the Reviewer (spec 086). The mid tier, at its own thinking,
 * read the way `roleTier` reads a tier: one with no model of its own follows the chat model. Null when nothing names a
 * model, and then a large change has no scouts.
 */
export function scoutTier(root: string): TierChoice | null {
  const config = readConfig(root)
  const found = config && tierOf(config, 'mid')
  return found ? { tier: found.tier, model: found.model, effort: found.effort } : null
}

/**
 * The model runner the change-review engine asks (spec 032): the Reviewer's one call on the review tier, with high
 * thinking, and its blind check on the checker tier. Both run with no tools and an empty context: in a Pi session in
 * this process, or, when the home names a launcher, in one run of the launcher's Pi. A scout of a large change runs on
 * the scout tier with its read-only tools, in this process only: with no checkout to read, or through a launcher, none
 * is asked. A host with no models asks nothing.
 */
export function piModelRunner({
  root,
  data,
  runtime,
  program = runProgram,
  pi = async () => (await loadPiCodingAgent()) as unknown as ReviewPi,
  onUsage,
  onAgentRequestFailure,
  tier,
}: PiAgentPlace & {
  program?: typeof runProgram
  /** Pi's coding agent, loaded when a session is first made. Tests hand in a fake. */
  pi?: () => Promise<ReviewPi>
  /** Hears each call that answered: its tier and model, and the model's own token count when it gave one (spec 058). */
  onUsage?: (call: CallUsage) => void
  onAgentRequestFailure?: () => void
  /** One tier for every call, whatever its pass: integrations' questions run on `fastTier` (093-reply-glosses). */
  tier?: (home: string) => TierChoice | null
}): ModelRunner {
  return async ({ pass, system, prompt, signal, cwd, reads }) => {
    const models = await runtime()
    const home = data()
    // A description made brief (086) runs on the mid tier, as a scout does, with no tools.
    const choice = tier ? tier(home) : pass === 'checker' ? checkerTier(home) : pass === 'scout' || pass === 'brief' ? scoutTier(home) : reviewTier(home)
    if (!models || !choice) return null
    let tokens: CallTokens | null = null
    const onTokens = (counted: CallTokens) => (tokens = counted)
    // Read on every call, so a launcher the home names now is the one asked.
    const launcher = readConfig(home)?.launcher
    let said: string
    if (pass === 'scout') {
      // A scout's tools are held inside the checkout by this process, which a launcher's Pi is not.
      if (launcher || !cwd) return null
      said = await askScout({ root, models, choice, system, prompt, signal, pi: await pi(), cwd, reads: reads ?? SCOUT_READS, onTokens, onAgentRequestFailure })
    } else if (launcher) said = await askLauncher({ launcher, choice, system, prompt, signal, program })
    else said = await askPi({ root, models, choice, system, prompt, signal, pi: await pi(), onTokens, onAgentRequestFailure })
    try {
      onUsage?.({ pass, tier: choice.tier, model: choice.model, at: new Date().toISOString(), ...(tokens ?? {}) })
    } catch {
      // What a call took is kept for the numbers; failing to keep it never fails the review.
    }
    return said
  }
}

/**
 * One question to the launcher's Pi, run once in its one-shot mode: no tools, no session kept, no skills, prompt
 * templates, themes, context files or project settings, on the tier's model and thinking. The question goes on
 * standard input and the system prompt in a private file kept only while the call runs, so neither is on the command
 * line. Pi's extensions stay when the launcher manages them, since one may bring the very provider.
 */
async function askLauncher({ launcher, choice, system, prompt, signal, program }: { launcher: NonNullable<TiersConfig['launcher']>; choice: TierChoice; system: string; prompt: string; signal: AbortSignal; program: typeof runProgram }): Promise<string> {
  const { piCommand, piEnvironment } = await import('hobkin/src/cli/launcher.mjs')
  const folder = mkdtempSync(join(tmpdir(), 'hobkin-review-call-'))
  const file = join(folder, 'system.md')
  try {
    writeFileSync(file, system, { mode: 0o600 })
    const { command, args } = piCommand(launcher, [
      '-p', '--no-session', '--no-tools',
      ...(launcher.managedExtensions ? [] : ['--no-extensions']),
      '--no-skills', '--no-prompt-templates', '--no-themes', '--no-context-files', '--no-approve',
      '--model', choice.model, '--thinking', choice.effort, '--system-prompt', file,
    ])
    const ran = await program(command, args, { cwd: folder, env: piEnvironment(launcher), input: prompt, timeoutMs: MODEL_DEADLINE_MS, group: true, signal })
    if (signal.aborted) throw new Error('The review was stopped before its model answered.')
    const failed = (why: string) => new Error(scrubText(`The ${choice.tier} tier's model, ${choice.model}, gave no answer through the launcher: ${why}`))
    if (!ran.started) throw failed(ran.reason)
    if (ran.timedOut) throw failed(`it was stopped after ${MODEL_DEADLINE_MS / 60_000} minutes.`)
    const said = ran.stdout.toString('utf8').trim()
    if (ran.code !== 0) throw failed(lastLine(ran.stderr.toString('utf8')) || lastLine(said) || `it stopped with code ${ran.code}.`)
    return said
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
}

/** The last line a program wrote that says something. */
const lastLine = (text: string) => text.trim().split('\n').filter((line) => line.trim()).at(-1)?.trim() ?? ''

/** Where a live agent runs: the home, hobkin's data folder (its config.json names the tiers), and Pi's models. */
interface PiAgentPlace {
  root: string
  data: () => string
  runtime: () => Promise<PiModelRuntime | undefined>
}

/** The parts of Pi's coding agent a review's sessions are made with. */
export interface ReviewPi {
  createAgentSession(options: Record<string, unknown>): Promise<{ session: PiSession; modelFallbackMessage?: string }>
  resolveCliModel(options: { cliModel: string; modelRuntime: unknown }): { model?: unknown; error?: string; warning?: string }
  SettingsManager: { inMemory(settings: Record<string, unknown>): unknown }
  SessionManager: { inMemory(cwd?: string): unknown }
  DefaultResourceLoader: new (options: Record<string, unknown>) => { reload?(): Promise<void> }
  createReadToolDefinition(cwd: string, options: { operations: Record<string, unknown> }): PiTool
  createLsToolDefinition(cwd: string, options: { operations: Record<string, unknown> }): PiTool
  createGrepToolDefinition(cwd: string): PiTool
}

/** A tool as Pi defines one, as far as a review reads and wraps it. */
export interface PiTool {
  name: string
  description?: string
  execute(toolCallId: string, params: Record<string, unknown>, signal?: AbortSignal, onUpdate?: unknown, context?: unknown): Promise<{ content: { type: string; text?: string }[]; details?: unknown }>
}

/** What a review's session of its own is made with: the home, Pi's models, the tier's choice, the system prompt and Pi. */
interface SessionPlace {
  root: string
  models: PiModelRuntime
  choice: TierChoice
  system: string
  pi: ReviewPi
}

/** One question put to a session, and who hears what it took. */
interface Asking {
  prompt: string
  signal: AbortSignal
  onTokens?: (tokens: CallTokens) => void
  onAgentRequestFailure?: () => void
}

/** The tools a session is given, and the folder they read. */
interface SessionTools {
  cwd: string
  names: readonly string[]
  defined: PiTool[]
}

/**
 * A Pi session of its own for one question, on the tier's model and thinking: in-memory settings and session, the
 * system prompt given, and nothing else of Pi's: no extensions, skills, prompt templates, themes or context files, from
 * the empty review-agent folder. It has no tool, or only the tools given, in the folder they read. A model Pi would fall
 * back from is refused.
 */
async function openSession({ root, models, choice, system, pi, tools }: SessionPlace & { tools?: SessionTools }): Promise<PiSession> {
  // Resolved the way hobkin resolves its own models, so a tier names a model the same way everywhere.
  const resolved = pi.resolveCliModel({ cliModel: choice.model, modelRuntime: models })
  if (resolved.error || resolved.warning || !resolved.model) throw new Error(`The ${choice.tier} tier's model, ${choice.model}, cannot be used: ${resolved.error ?? resolved.warning ?? 'Pi does not have it.'}`)
  const model = resolved.model
  const folder = join(root, 'client', 'review-agent')
  if (!existsSync(folder)) mkdirSync(folder, { recursive: true, mode: 0o700 })
  const settingsManager = pi.SettingsManager.inMemory({ compaction: { enabled: false }, retry: { enabled: true } })
  const resourceLoader = new pi.DefaultResourceLoader({
    cwd: folder,
    agentDir: folder,
    settingsManager,
    noExtensions: true,
    noSkills: true,
    noPromptTemplates: true,
    noThemes: true,
    noContextFiles: true,
    systemPrompt: system,
  })
  await resourceLoader.reload?.()
  const { session, modelFallbackMessage } = await pi.createAgentSession({
    cwd: tools?.cwd ?? folder,
    agentDir: folder,
    modelRuntime: models,
    model,
    thinkingLevel: choice.effort,
    ...(tools ? { tools: [...tools.names], customTools: tools.defined } : { noTools: 'all', tools: [] }),
    resourceLoader,
    settingsManager,
    sessionManager: pi.SessionManager.inMemory(folder),
  })
  // Pi falls back to another model when the one asked for cannot run. A review then says so instead of running on it.
  if (modelFallbackMessage) {
    session.dispose()
    throw new Error(modelFallbackMessage)
  }
  return session
}

/** One question to a model in a session of its own, with no tools: its written answer, as text. */
async function askPi({ prompt, signal, onTokens, onAgentRequestFailure, ...place }: SessionPlace & Asking): Promise<string> {
  return askSession(await openSession(place), prompt, signal, onTokens, onAgentRequestFailure)
}

/** What a scout reads a change with: Pi's read and ls, and a search of the checkout's own files with git's grep. */
export const SCOUT_TOOLS = ['read', 'grep', 'ls'] as const

/**
 * One area of a large change, read by a scout in a session of its own (spec 086): in the review's checkout, with the
 * scout's tools and no other. A session that comes up with any other tool active is closed before it is asked anything.
 */
async function askScout({ prompt, signal, onTokens, onAgentRequestFailure, cwd, reads, ...place }: SessionPlace & Asking & { cwd: string; reads: number }): Promise<string> {
  const session = await openSession({ ...place, tools: { cwd, names: SCOUT_TOOLS, defined: scoutTools(place.pi, cwd, reads) } })
  const active = session.getActiveToolNames?.() ?? []
  const onlyScoutTools = active.length === SCOUT_TOOLS.length && SCOUT_TOOLS.every((name) => active.includes(name))
  if (!onlyScoutTools) {
    session.dispose()
    throw new Error(`The scout's session came up with ${active.join(', ') || 'no tools'}, not only ${SCOUT_TOOLS.join(', ')}, so it was not asked.`)
  }
  return askSession(session, prompt, signal, onTokens, onAgentRequestFailure)
}

const git = promisify(execFile)
const GREP_TIMEOUT_MS = 20_000
/** The most lines of matches a search gives when the scout names no limit, and the most characters it gives in all. */
const GREP_LINES = 100
const GREP_CHARS = 50_000

/**
 * The tools a scout reads a large change with (spec 086), each held inside the review's checkout: a path whose real
 * path, links followed, is outside the checkout or in git's own folder is refused with a reason the model can act on.
 * Pi's own read and ls read through that hold; grep is git's own, over the files git tracks there, run with no shell.
 * Nothing writes, runs a shell or reaches the network. Each call counts as it starts: past `reads` files read, or as
 * many searches and listings, every call is refused and the scout is told to answer now.
 */
export function scoutTools(pi: ReviewPi, cwd: string, reads: number): PiTool[] {
  const top = realpathSync(cwd)
  const held = (path: string): string => {
    let real: string
    try {
      real = realpathSync(path)
    } catch {
      throw new Error(`${path} does not exist in the change's checkout.`)
    }
    const inside = relative(top, real)
    const leaves = inside === '..' || inside.startsWith(`..${sep}`) || isAbsolute(inside)
    if (leaves || inside.split(sep).includes('.git')) {
      throw new Error(`${path} is not one of the change's files: a scout reads only inside the change's checkout, by a path in it, and never git's own folder.`)
    }
    return real
  }

  let read = 0
  let searched = 0
  const spent = (what: string) => new Error(`This scout has used its ${reads} ${what}. Read nothing more: answer now with the JSON object.`)
  const counted = (tool: PiTool, more: () => boolean, what: string): PiTool => ({
    ...tool,
    execute: async (...args) => {
      if (!more()) throw spent(what)
      return tool.execute(...args)
    },
  })

  const reader = pi.createReadToolDefinition(cwd, {
    operations: {
      access: async (path: string) => access(held(path), constants.R_OK),
      readFile: async (path: string) => readFile(held(path)),
    },
  })
  const lister = pi.createLsToolDefinition(cwd, {
    operations: {
      exists: (path: string) => Boolean(held(path)),
      stat: (path: string) => statSync(held(path)),
      readdir: (path: string) => readdirSync(held(path)),
    },
  })
  const search: PiTool = {
    ...pi.createGrepToolDefinition(cwd),
    description: `Search the checkout's files for a pattern with git's grep: an extended regular expression, or plain text with literal. Gives each matching line with its path and line number, at most ${GREP_LINES} unless a limit says otherwise.`,
    execute: async (_id, params, signal) => ({ content: [{ type: 'text', text: await gitGrep(top, held, params, signal) }] }),
  }
  return [
    counted(reader, () => ++read <= reads, 'file reads'),
    counted(search, () => ++searched <= reads, 'searches'),
    counted(lister, () => ++searched <= reads, 'searches'),
  ]
}

/** A search of the files git tracks in the checkout, under a path in it and matching a glob when given, as Pi's grep takes them. */
async function gitGrep(top: string, held: (path: string) => string, { pattern, path, glob, ignoreCase, literal, context, limit }: Record<string, unknown>, signal?: AbortSignal): Promise<string> {
  if (typeof pattern !== 'string' || !pattern) throw new Error('grep needs a pattern.')
  const under = relative(top, held(resolve(top, typeof path === 'string' && path ? path : '.')))
  const spec = typeof glob === 'string' && glob ? `:(glob)${join(under, glob.includes('/') ? glob : `**/${glob}`)}` : under || '.'
  const around = Math.max(0, Math.min(10, Math.floor(Number(context) || 0)))
  const args = [
    '-C', top, '--no-pager', 'grep', '--no-color', '-n', '-I',
    ...(ignoreCase === true ? ['-i'] : []),
    literal === true ? '-F' : '-E',
    ...(around ? [`--context=${around}`] : []),
    '-e', pattern, '--', spec,
  ]

  let found: string
  try {
    const ran = await git('git', args, {
      cwd: top,
      encoding: 'utf8',
      timeout: GREP_TIMEOUT_MS,
      maxBuffer: GREP_CHARS * 8,
      env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' },
      ...(signal ? { signal } : {}),
    })
    found = ran.stdout
  } catch (error) {
    // git grep ends with 1 when nothing matched, and with another code when it could not search.
    const failed = error as { code?: unknown; stderr?: unknown }
    if (failed.code === 1) return 'No matches found.'
    throw new Error(`The search failed: ${lastLine(String(failed.stderr ?? '')) || String(error)}`)
  }

  const lines = found.split('\n').filter(Boolean)
  const most = Math.max(1, Math.floor(Number(limit) || GREP_LINES)) * (around ? 2 * around + 2 : 1)
  const kept = lines.slice(0, most).join('\n')
  const shown = kept.slice(0, GREP_CHARS)
  const cut = lines.length > most || shown.length < kept.length
  return cut ? `${shown}\n\n[More matches were left out: narrow the search.]` : shown
}

/** How long one model call may run. One still going by then is stopped, and fails saying so. */
export const MODEL_DEADLINE_MS = 10 * 60_000

/**
 * Asks a session one question and answers with what the model wrote, then disposes of the session. A call whose run
 * was stopped before it started is never asked. One stopped on the way, by its run or by its deadline, stops the
 * session and fails: what it wrote by then is no answer.
 */
export async function askSession(session: PiSession, prompt: string, signal: AbortSignal, onTokens?: (tokens: CallTokens) => void, onAgentRequestFailure?: () => void): Promise<string> {
  const deadline = new AbortController()
  const timer = setTimeout(() => deadline.abort(), MODEL_DEADLINE_MS)
  const stop = AbortSignal.any([signal, deadline.signal])
  let halt = () => {}
  const halted = new Promise<void>((resolve) => {
    halt = () => {
      void session.abort().catch(() => {})
      resolve()
    }
  })
  const stopped = () =>
    new Error(deadline.signal.aborted ? `The model gave no answer within ${MODEL_DEADLINE_MS / 60_000} minutes, so it was stopped.` : 'The review was stopped before its model answered.')
  stop.addEventListener('abort', halt, { once: true })
  let unsubscribe: (() => void) | undefined
  try {
    // A listener added to a signal that is already aborted is never called, so that call is refused here.
    if (stop.aborted) throw stopped()
    if (onAgentRequestFailure) unsubscribe = session.subscribe?.(event => {
      if (!stop.aborted && event.type === 'message_end' && event.message?.role === 'assistant' && event.message.stopReason === 'error') {
        try { onAgentRequestFailure() } catch { /* An observer cannot fail the call. */ }
      }
    })
    // Waited for only until it is stopped, so a session slow to stop never holds the run.
    await Promise.race([session.prompt(prompt), halted])
    if (stop.aborted) throw stopped()
    const reply = [...session.messages].reverse().find((message) => message.role === 'assistant')
    const parts = Array.isArray(reply?.content) ? reply.content : []
    // What the call took, from the model's own count on each of its answers in this session of its own (spec 058).
    const tokens = tokensOf(session.messages.filter((message) => message.role === 'assistant').map((message) => message.usage))
    if (tokens) onTokens?.(tokens)
    return parts.filter((part) => part.type === 'text').map((part) => String(part.text ?? '')).join('\n')
  } finally {
    clearTimeout(timer)
    stop.removeEventListener('abort', halt)
    unsubscribe?.()
    session.dispose()
  }
}

export interface PiSession {
  prompt(text: string): Promise<void>
  abort(): Promise<void>
  dispose(): void
  subscribe?(listener: (event: { type: string; message?: { role?: string; stopReason?: string } }) => void): () => void
  messages: { role?: string; content?: { type?: string; text?: unknown }[]; usage?: unknown }[]
  /** The tools the session's model can call, which a scout's session is checked by before it is asked. */
  getActiveToolNames?(): string[]
}
