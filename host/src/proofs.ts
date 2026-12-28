import { existsSync, readdirSync, readFileSync, statSync, watch, type FSWatcher } from 'node:fs'
import { delimiter, join } from 'node:path'
import { proofResults, resultStamp } from 'hobkin/src/cli/proof/result-index.mjs'
import type { ProofOutcome, ProofRun, ProofRunSummary, ProofsState, ProofStep, ProofStepId, ProofTools } from '#shared/protocol/proofs.ts'
import { Unavailable, type HostHandlers } from './commands.ts'

/**
 * TLA+ proof runs for the window (_specs/050-tla-proofs). Hobkin's `hobkin proof check` writes each run under
 * `<home>/proofs/<id>/`: `events.jsonl` and a `pid` while it runs, `result.json` when it ends. The host only reads those
 * files, keeps the `proofs` slice, and passes stop, again and setup to the runtime's own functions.
 */

/** Runs the slice keeps besides the ones still running. */
const RECENT_RUNS = 20
/** A run is read again at most this often, so a busy TLC reaches the window at most twice a second. */
const MIN_GAP_MS = 500
/** How often the folder is looked at when the watcher says nothing. */
const POLL_MS = 1000
/** A run with no pid file is taken as still running while its events are this fresh. */
const FRESH_EVENTS_MS = 30000

const STEPS: ProofStepId[] = ['parse', 'check', 'prove']
const FINAL: ProofOutcome[] = ['holds', 'broken', 'error', 'stopped']

type Json = Record<string, unknown>

const asObject = (value: unknown): Json => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Json) : {})
const asNumber = (value: unknown, fallback = 0) => (typeof value === 'number' && Number.isFinite(value) ? value : fallback)

const readText = (path: string): string | null => {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return null
  }
}

const readJson = (path: string): Json | null => {
  const text = readText(path)
  if (text === null) return null
  try {
    return asObject(JSON.parse(text))
  } catch {
    return null
  }
}

/** The events a run wrote, in order. A line cut off by a write in progress is left out. */
function readEvents(path: string): Json[] {
  const text = readText(path)
  if (!text) return []
  return text.split('\n').flatMap((line) => {
    if (!line.trim()) return []
    try {
      return [asObject(JSON.parse(line))]
    } catch {
      return []
    }
  })
}

const emptySteps = (): ProofStep[] => STEPS.map((id) => ({ id, state: 'waiting', note: '' }))

/** A run as its events say so far. Every field an event does not carry keeps its empty value. */
export function foldEvents(id: string, events: Json[]): ProofRun {
  const run: ProofRun = {
    id,
    spec: '',
    tool: 'TLC',
    workers: 0,
    started: '',
    outcome: 'checking',
    steps: emptySteps(),
    stats: { generated: 0, distinct: 0, queue: 0, depth: 0 },
    rules: [],
    actions: [],
    samples: [],
    definitions: [],
    log: [],
  }
  let startedAt = NaN
  const stepById = new Map<string, ProofStep>(run.steps.map((s) => [s.id, s]))
  const ruleIndex = new Map<string, number>()
  const actionIndex = new Map<string, number>()
  for (const event of events) {
    const at = typeof event.at === 'string' ? event.at : undefined
    switch (event.type) {
      case 'start': {
        for (const key of ['project', 'item', 'spec', 'head', 'tool', 'model'] as const) if (typeof event[key] === 'string') run[key] = event[key]
        if (typeof event.workers === 'number') run.workers = event.workers
        if (at) run.started = at
        startedAt = Date.parse(run.started)
        break
      }
      case 'step': {
        const step = typeof event.step === 'string' ? stepById.get(event.step) : undefined
        if (step) {
          if (typeof event.state === 'string') step.state = event.state as ProofStep['state']
          if (typeof event.note === 'string') step.note = event.note
        }
        break
      }
      case 'progress':
      case 'stats': {
        run.stats = {
          generated: asNumber(event.generated, run.stats.generated),
          distinct: asNumber(event.distinct, run.stats.distinct),
          queue: asNumber(event.queue, run.stats.queue),
          depth: asNumber(event.depth, run.stats.depth),
        }
        const when = at ? Date.parse(at) : NaN
        const ms = typeof event.ms === 'number' ? event.ms : Number.isNaN(when) || Number.isNaN(startedAt) ? NaN : when - startedAt
        if (!Number.isNaN(ms)) run.samples.push({ at: ms, distinct: run.stats.distinct })
        break
      }
      case 'rule': {
        if (typeof event.name !== 'string') break
        const rule = { name: event.name, kind: event.kind, status: event.status, ...(typeof event.words === 'string' ? { words: event.words } : {}) } as ProofRun['rules'][number]
        const idx = ruleIndex.get(rule.name)
        if (idx === undefined) {
          ruleIndex.set(rule.name, run.rules.length)
          run.rules.push(rule)
        } else {
          run.rules[idx] = { ...run.rules[idx], ...rule }
        }
        break
      }
      case 'action': {
        if (typeof event.name !== 'string') break
        const action = { name: event.name, count: asNumber(event.count), ...(typeof event.code === 'string' ? { code: event.code } : {}) }
        const idx = actionIndex.get(action.name)
        if (idx === undefined) {
          actionIndex.set(action.name, run.actions.length)
          run.actions.push(action)
        } else {
          run.actions[idx] = { ...run.actions[idx], ...action }
        }
        break
      }
      case 'definitions':
        if (Array.isArray(event.definitions)) run.definitions = event.definitions as ProofRun['definitions']
        break
      case 'trace':
        if (Array.isArray(event.states)) {
          run.trace = event.states as ProofRun['trace']
          run.traceLength = event.states.length
        }
        break
      case 'graph':
        if (event.graph) run.graph = event.graph as ProofRun['graph']
        break
      case 'proof':
        if (Array.isArray(event.obligations)) run.proof = { strict: event.strict === true, obligations: event.obligations as never }
        break
      case 'log':
        if (typeof event.text === 'string') run.log.push({ at: at ?? '', text: event.text, tone: (event.tone as never) ?? 'running', ...(typeof event.detail === 'string' ? { detail: event.detail } : {}) })
        break
      case 'end': {
        if (FINAL.includes(event.outcome as ProofOutcome)) run.outcome = event.outcome as ProofOutcome
        if (typeof event.message === 'string') run.message = event.message
        if (typeof event.broken === 'string') run.broken = event.broken
        if (at) run.finished = at
        break
      }
    }
  }
  return run
}

/** What the slice carries of a whole run, with how fast new states come in while it checks. */
export function summaryOf(run: ProofRun): ProofRunSummary {
  const { samples, trace: _trace, graph: _graph, definitions: _definitions, proof: _proof, log: _log, ...summary } = run
  const [before, after] = samples.slice(-2)
  const seconds = before && after ? (after.at - before.at) / 1000 : 0
  const rate = run.outcome === 'checking' && seconds > 0 ? Math.max(0, Math.round((after!.distinct - before!.distinct) / seconds)) : undefined
  return { ...summary, ...(rate === undefined ? {} : { rate }) }
}

export const pidAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    // Not allowed to signal it means it exists.
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

const readPid = (folder: string): number | null => {
  const pid = Number.parseInt(readText(join(folder, 'pid'))?.trim() ?? '', 10)
  return Number.isInteger(pid) && pid > 0 ? pid : null
}

export interface ReadOptions {
  alive?: (pid: number) => boolean
  now?: () => number
  /** Runs the host ended itself, by id: when the runtime could not record `stopped`, the window still shows it. */
  stopped?: ReadonlySet<string>
}

function resultComplete(result: Json): boolean {
  return (
    typeof result.spec === 'string' &&
    typeof result.tool === 'string' &&
    typeof result.workers === 'number' &&
    typeof result.started === 'string' &&
    result.stats !== undefined &&
    Array.isArray(result.steps) &&
    Array.isArray(result.rules) &&
    Array.isArray(result.actions) &&
    Array.isArray(result.samples) &&
    Array.isArray(result.definitions) &&
    Array.isArray(result.log)
  )
}

/** One run from its folder: `result.json` over what the events say, or the events alone while it runs. Null when the folder holds neither. */
export function readRun(folder: string, id: string, options: ReadOptions = {}): ProofRun | null {
  return fromResult(folder, id, readJson(join(folder, 'result.json')), options)
}

function fromResult(folder: string, id: string, result: Json | null, { alive = pidAlive, now = Date.now, stopped }: ReadOptions): ProofRun | null {
  if (result && resultComplete(result)) {
    const run = { ...result, id } as ProofRun
    if (!FINAL.includes(run.outcome)) run.outcome = 'error'
    return run
  }
  const eventsPath = join(folder, 'events.jsonl')
  const events = existsSync(eventsPath) ? readEvents(eventsPath) : []
  if (!result && !events.length) return null

  const folded = foldEvents(id, events)
  if (result) {
    const run = { ...folded, ...result, id, steps: Array.isArray(result.steps) ? (result.steps as ProofStep[]) : folded.steps } as ProofRun
    run.samples = Array.isArray(result.samples) ? (result.samples as ProofRun['samples']) : folded.samples
    run.definitions = Array.isArray(result.definitions) ? (result.definitions as ProofRun['definitions']) : folded.definitions
    run.log = Array.isArray(result.log) ? (result.log as ProofRun['log']) : folded.log
    if (!FINAL.includes(run.outcome)) run.outcome = 'error'
    return run
  }

  if (FINAL.includes(folded.outcome)) return folded
  // No result yet: the run is going if its process is, or if there is no pid and the events are still fresh.
  const pid = readPid(folder)
  const lastWrite = (() => {
    try {
      return statSync(eventsPath).mtimeMs
    } catch {
      return 0
    }
  })()
  const running = pid !== null ? alive(pid) : now() - lastWrite < FRESH_EVENTS_MS
  if (running) return folded
  if (stopped?.has(id)) return { ...folded, outcome: 'stopped', finished: folded.finished ?? new Date(now()).toISOString() }
  return { ...folded, outcome: 'error', message: folded.message ?? 'The run ended without a result.', finished: folded.finished ?? new Date(lastWrite || now()).toISOString() }
}

/** The tools Hobkin needs, found without running any of them. Null for one that is missing. */
export function findTools(home: string, env: NodeJS.ProcessEnv = process.env): ProofTools {
  const inPath = (name: string, extra: string[] = []) =>
    [...extra, ...(env.PATH ?? '').split(delimiter)].filter(Boolean).map((dir) => join(dir, name)).find((path) => existsSync(path)) ?? null
  // `hobkin proof setup` puts its Java runtime in tools/java on a Mac without one, the jar in tools/tla and TLAPS in tools/tlaps.
  const java = env.JAVA_HOME && existsSync(join(env.JAVA_HOME, 'bin', 'java')) ? join(env.JAVA_HOME, 'bin', 'java') : inPath('java', [join(home, 'tools', 'java', 'Contents', 'Home', 'bin'), '/opt/homebrew/opt/openjdk/bin', '/usr/local/opt/openjdk/bin'])
  const jar = [env.TLA2TOOLS, join(home, 'tools', 'tla', 'tla2tools.jar')].find((path): path is string => !!path && existsSync(path))
  const tlaps = inPath('tlapm', [join(home, 'tools', 'tlaps', 'bin'), join(home, 'tools', 'tlaps')])
  // macOS ships /usr/bin/java as a stub that only asks for an install, so it is not a Java.
  return { java: java === '/usr/bin/java' ? null : java, tlc: jar ?? null, tlaps }
}

export interface KeeperOptions {
  /** Hobkin's home, or null while there is none. */
  home: () => string | null
  /** Asked when the slice changed. */
  onChange: () => void
  tools?: (home: string) => ProofTools | Promise<ProofTools>
  alive?: (pid: number) => boolean
  now?: () => number
  /** Turn the folder watch off: a test of the poll. */
  watch?: boolean
  pollMs?: number
  /**
   * The changes that still wait for the user. The slice keeps the newest ended run of each of their models at any age,
   * so a review finds a check made before 20 newer runs ended. Without it, or when it throws, the slice is the newest 20.
   */
  waiting?: () => Iterable<{ project: string; item: string }>
}

/** Keeps the `proofs` slice: reads the folder when it changes and now and then, each run at most twice a second. */
export class ProofsKeeper {
  state: ProofsState = { runs: [] }
  private stateJson = JSON.stringify({ runs: [] })
  /** Runs the host ended itself because the runtime could not record it. */
  readonly stopped = new Set<string>()
  private readonly options: KeeperOptions
  private readonly cache = new Map<string, { at: number; signature: string; run: ProofRunSummary; startedMs: number }>()
  private watcher: FSWatcher | null = null
  private watching: string | null = null
  /** The home whose folder, or the home itself while it has no folder, the watch follows. */
  private watchedHome: string | null = null
  private timer: NodeJS.Timeout | null = null
  private poll: NodeJS.Timeout
  private last = -Infinity
  private tools: ProofTools | null = null
  private toolsFor: string | null = null
  private closed = false

  constructor(options: KeeperOptions) {
    this.options = options
    this.poll = setInterval(() => {
      if (this.missable()) this.schedule()
    }, options.pollMs ?? POLL_MS)
    this.poll.unref()
    this.schedule()
  }

  /**
   * Whether the watch could miss something: it does not follow this home yet, or a run is checking, whose process can
   * end without writing a file. Otherwise every change reaches the watch, and the poll has nothing to read.
   */
  private missable(): boolean {
    return !this.watcher || this.watchedHome !== this.options.home() || this.state.runs.some((run) => run.outcome === 'checking')
  }

  private now = () => (this.options.now ?? Date.now)()

  /** Looks for the tools again, such as after a setup. */
  async findTools(): Promise<void> {
    const home = this.options.home()
    if (!home) return
    try {
      this.tools = await (this.options.tools ?? findTools)(home)
    } catch {
      this.tools = { java: null, tlc: null, tlaps: null }
    }
    this.schedule()
  }

  /** Reads soon, and never twice inside the gap. */
  schedule(): void {
    if (this.closed || this.timer) return
    const wait = Math.max(0, this.last + MIN_GAP_MS - this.now())
    this.timer = setTimeout(() => {
      this.timer = null
      this.scan()
    }, wait)
    this.timer.unref()
  }

  /** The run now, read afresh. */
  run(id: string): ProofRun | null {
    const home = this.options.home()
    return home ? readRun(join(home, 'proofs', id), id, this.readOptions()) : null
  }

  close(): void {
    this.closed = true
    clearInterval(this.poll)
    if (this.timer) clearTimeout(this.timer)
    this.watcher?.close()
  }

  private readOptions(): ReadOptions {
    return { alive: this.options.alive, now: this.options.now, stopped: this.stopped }
  }

  /** Follows the runs' folder, or the home for that folder alone while it has none. */
  private watchFolder(home: string, folder: string, exists: boolean): void {
    const target = exists ? folder : home
    if (this.options.watch === false || this.watching === target) return
    this.watcher?.close()
    this.watcher = null
    this.watching = target
    this.watchedHome = home
    try {
      this.watcher = exists
        ? watch(folder, { recursive: true }, () => this.schedule())
        : watch(home, (_event, name) => {
          if (name === null || name === 'proofs') this.schedule()
        })
      this.watcher.on('error', () => {
        this.watcher?.close()
        this.watcher = null
      })
      // Anything made between the last read and the watch is read once more.
      this.schedule()
    } catch {
      // The poll still looks.
    }
  }

  private scan(): void {
    this.last = this.now()
    const home = this.options.home()
    const folder = home ? join(home, 'proofs') : null
    if (home && this.toolsFor !== home) {
      this.toolsFor = home
      void this.findTools()
    }
    const exists = folder !== null && existsSync(folder)
    const ids = exists ? readdirSync(folder, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name) : []
    if (home && folder) this.watchFolder(home, folder, exists)

    const idSet = new Set(ids)
    const entries: { run: ProofRunSummary; startedMs: number }[] = []
    if (home && folder && exists) {
      const index = proofResults(home)
      for (const id of ids) {
        const entry = this.summary(join(folder, id), id, index)
        if (entry) entries.push(entry)
      }
      index.save(idSet)
    }
    for (const id of this.cache.keys()) if (!idSet.has(id)) this.cache.delete(id)
    entries.sort((a, b) => (b.startedMs - a.startedMs) || b.run.id.localeCompare(a.run.id))
    const runs = entries.map((e) => e.run)
    const keepSet = new Set<ProofRunSummary>()
    const endedSet = new Set<ProofRunSummary>()
    let endedCount = 0
    for (let i = 0; i < runs.length; i++) {
      const run = runs[i]!
      if (run.outcome === 'checking') {
        keepSet.add(run)
      } else if (endedCount < RECENT_RUNS) {
        endedCount += 1
        endedSet.add(run)
        keepSet.add(run)
      }
    }
    for (const run of this.owed(runs, endedSet)) keepSet.add(run)
    const kept = runs.filter((run) => keepSet.has(run))

    const next: ProofsState = { runs: kept, ...(this.tools ? { tools: this.tools } : {}) }
    const nextJson = JSON.stringify(next)
    if (nextJson === this.stateJson) return
    this.state = next
    this.stateJson = nextJson
    this.options.onChange()
  }

  /** The newest ended run of each model of each waiting change that the newest runs left out. `runs` is newest first. */
  private owed(runs: ProofRunSummary[], ended: ReadonlySet<ProofRunSummary>): ProofRunSummary[] {
    if (!this.options.waiting) return []
    let waiting: Set<string>
    try {
      waiting = new Set<string>()
      for (const { project, item } of this.options.waiting()) waiting.add(`${project}\u0000${item}`)
    } catch {
      return []
    }
    if (!waiting.size) return []
    const seen = new Set<string>()
    const result: ProofRunSummary[] = []
    for (let i = 0; i < runs.length; i++) {
      const run = runs[i]!
      if (run.outcome === 'checking' || !run.project || !run.item || !waiting.has(`${run.project}\u0000${run.item}`)) continue
      const model = `${run.project}\u0000${run.item}\u0000${run.spec}`
      if (seen.has(model)) continue
      seen.add(model)
      if (!ended.has(run)) result.push(run)
    }
    return result
  }

  /** A run's summary, kept while its files are unchanged and, while it runs, for at least the gap. */
  private summary(folder: string, id: string, index: ReturnType<typeof proofResults>): { run: ProofRunSummary; startedMs: number } | null {
    const held = this.cache.get(id)
    const resultFile = statSync(join(folder, 'result.json'), { throwIfNoEntry: false, bigint: true })
    let signature = resultFile ? resultStamp(resultFile) : '-'
    for (const name of ['events.jsonl', 'pid']) {
      const stat = statSync(join(folder, name), { throwIfNoEntry: false })
      signature += '|' + (stat ? `${stat.mtimeMs}:${stat.size}` : '-')
    }
    const finished = held?.run.outcome !== undefined && held.run.outcome !== 'checking'
    if (held && held.signature === signature && (finished || this.now() - held.at < MIN_GAP_MS)) return held
    let result: Json | null = null
    if (resultFile) {
      try { result = asObject(index.read(id, resultFile)) } catch { /* Incomplete result: use the events. */ }
    }
    const run = fromResult(folder, id, result, this.readOptions())
    if (!run) return null
    const summary = summaryOf(run)
    const entry = { at: this.now(), signature, run: summary, startedMs: Date.parse(summary.started || '') }
    this.cache.set(id, entry)
    return entry
  }
}

/** The runtime's own proof functions, each present only when the runtime running now has it. */
export interface ProofRuntime {
  findTools?: (home: string) => Promise<ProofTools>
  /** Ends a run and records `stopped`. */
  stop?: (input: { home: string; id: string }) => Promise<unknown> | unknown
  /** Starts a fresh review check. Repeat requests use the guarded saved-run route instead. */
  check?: (input: { home: string; spec: string; cfg?: string; root?: string; project?: string; item?: string; head?: string; minutes?: number }) => Promise<unknown> | unknown
  /** Repeats an exact saved proof only after the checker has admitted the new run. */
  again?: (input: { home: string; id: string }) => Promise<unknown> | unknown
  /** Downloads the pinned tools. */
  setup?: (input: { home: string }) => Promise<unknown> | unknown
}

const FUNCTIONS: { key: keyof ProofRuntime; names: string[] }[] = [
  { key: 'stop', names: ['requestProofStop'] },
  { key: 'check', names: ['checkProof', 'runProofCheck', 'proofCheck', 'check'] },
  { key: 'again', names: ['startProofAgain'] },
  { key: 'findTools', names: ['findTools'] },
  { key: 'setup', names: ['setupProof', 'setupProofTools', 'proofSetup', 'setup'] },
]
const MODULES = ['check', 'again-command', 'record', 'setup', 'tools']

let cachedProofRuntime: Promise<ProofRuntime> | null = null

/** The runtime's proof functions through dynamic imports, so a runtime without them leaves the host working. */
export async function loadProofRuntime(): Promise<ProofRuntime> {
  return (cachedProofRuntime ??= (async () => {
    const loaded = await Promise.all(
      MODULES.map((file) =>
        import(/* @vite-ignore */ `hobkin/src/cli/proof/${file}.mjs`).then(
          (mod) => mod as Record<string, unknown>,
          () => null,
        ),
      ),
    )
    const runtime: ProofRuntime = {}
    for (const module of loaded) {
      if (!module) continue
      for (const { key, names } of FUNCTIONS) {
        if (runtime[key]) continue
        const name = names.find((candidate) => typeof module[candidate] === 'function')
        if (name) runtime[key] = module[name] as never
      }
    }
    return runtime
  })())
}

export interface ProofSeat {
  keeper: ProofsKeeper
  /** Hobkin's home. Throws `Unavailable` while there is none. */
  home: () => string
  runtime?: () => Promise<ProofRuntime>
}

type ProofCommand = 'proof.get' | 'proof.stop' | 'proof.again' | 'proof.setup'

const messageOf = (value: unknown): string | null => {
  if (typeof value === 'string') return value
  const message = asObject(value).message
  return typeof message === 'string' ? message : null
}

export function proofHandlers({ keeper, home, runtime = loadProofRuntime }: ProofSeat): Pick<HostHandlers, ProofCommand> {
  const missing = (what: string) => new Unavailable(`The Hobkin running now cannot ${what}. Restart Hobkin so it loads the version with TLA+ proofs.`)
  const read = (id: string) => {
    const run = keeper.run(id)
    if (!run) throw new Error(`There is no proof run ${id}.`)
    return run
  }
  const refreshed = () => {
    keeper.schedule()
  }

  return {
    'proof.get': ({ id }) => read(id),
    'proof.stop': async ({ id }) => {
      const selectedHome = home()
      const run = read(id)
      if (run.outcome !== 'checking') return { message: `Run ${id} had already ended: ${run.outcome}.` }
      // Never fall back to signalling on-disk PIDs: the run process must acknowledge the request.
      const stop = (await runtime()).stop
      if (!stop) throw missing('safely stop a proof check')
      if (home() !== selectedHome) throw new Unavailable('The connected proof home changed.')
      const said = await stop({ home: selectedHome, id })
      refreshed()
      return { message: messageOf(said) ?? 'Stop was not confirmed.' }
    },
    'proof.again': async ({ id }) => {
      const selectedHome = home()
      const run = read(id)
      if (run.outcome === 'checking') return { message: 'This run has not ended yet.' }
      const again = (await runtime()).again
      if (!again) throw missing('start a proof check again')
      if (home() !== selectedHome) throw new Unavailable('The connected proof home changed.')
      const said = await again({ home: selectedHome, id })
      refreshed()
      const started = asObject(said).id
      return { message: messageOf(said) ?? 'Proof repeat was not confirmed.', ...(typeof started === 'string' && started !== id ? { id: started } : {}) }
    },
    'proof.setup': async () => {
      const selectedHome = home()
      const setup = (await runtime()).setup
      if (!setup) throw missing('set up the proof tools')
      if (home() !== selectedHome) throw new Unavailable('The connected proof home changed.')
      const said = await setup({ home: selectedHome })
      await keeper.findTools()
      return { message: messageOf(said) ?? 'The proof tools are ready.' }
    },
  }
}
