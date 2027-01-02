import assert from 'node:assert/strict'
import { execFileSync, type spawn } from 'node:child_process'
import { EventEmitter, once } from 'node:events'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { PassThrough, Writable } from 'node:stream'
import { setTimeout as delay } from 'node:timers/promises'
import { test, type TestContext } from 'node:test'
import { HobkinApplication, type QuestionAnswer } from 'hobkin/src/cli/application.mjs'
import { followUsage, sessionError, sessionUsage } from 'hobkin/src/cli/work/store.mjs'
import { CLAUDE_CODE_DEFAULTS, type ClaudeCodeSettings } from '#shared/protocol/claude-code.ts'
import { ContextWindows } from '../src/claude-code/context-windows.ts'
import { autoCompacts, runClaudeHarness, type ClaudeChild, type ClaudeHarnessOptions, type ClaudeHarnessRequest, type ClaudeHarnessResult, type ClaudeRunSetup } from '../src/claude-code/harness.ts'
import type { Ask, AskRequest } from '../src/questions.ts'
import { temporaryDirectory } from './support.ts'

const RUN_ID = '0b7e4f2a-3c5d-4e6f-8a9b-1c2d3e4f5a6b'
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const MODEL = 'claude-sonnet-4-5'
const TITLE = 'Fix the flaky cache test'
const DIRECTIONS = 'Work in the background and say what you did.'
const SETTINGS: ClaudeCodeSettings = { ...CLAUDE_CODE_DEFAULTS, enabled: true, model: 'sonnet', effort: 'tier', permissions: 'ask' }

type Line = Record<string, any>

/** The `claude` process as the harness sees it: lines in on stdin, records out on stdout, and its end. Nothing runs. */
class FakeClaude extends EventEmitter {
  pid: number | undefined = 4242
  readonly stdout = new PassThrough()
  readonly stderr = new PassThrough()
  readonly stdin: Writable
  readonly written: Line[] = []
  inputClosed = false
  exited = false
  /** What it does when its process group is signalled. By default it dies. */
  onSignal = (signal: string) => this.exit(null, signal)

  constructor() {
    super()
    let pending = ''
    this.stdin = new Writable({
      write: (chunk, _encoding, done) => {
        pending += String(chunk)
        for (let end = pending.indexOf('\n'); end !== -1; end = pending.indexOf('\n')) {
          this.written.push(JSON.parse(pending.slice(0, end)))
          pending = pending.slice(end + 1)
        }
        done()
      },
      final: (done) => {
        this.inputClosed = true
        done()
      },
    })
  }

  print(...records: Line[]) {
    for (const record of records) this.stdout.write(`${JSON.stringify(record)}\n`)
  }

  exit(code: number | null, signal: string | null = null) {
    if (this.exited) return
    this.exited = true
    this.stdout.end()
    this.stderr.end()
    this.emit('exit', code, signal)
    void Promise.all([once(this.stdout, 'end'), once(this.stderr, 'end')]).then(() => this.emit('close', code, signal))
  }

  kill() {
    return true
  }
}

async function until(check: () => unknown, what = 'the expected state'): Promise<void> {
  const deadline = Date.now() + 3000
  while (!check()) {
    if (Date.now() > deadline) throw Error(`Timed out waiting for ${what}.`)
    await delay(1)
  }
}

type ClaudeTurn = (request: ClaudeHarnessRequest, options?: ClaudeHarnessOptions) => Promise<ClaudeHarnessResult>

interface Launch {
  settings?: ClaudeCodeSettings
  request?: Partial<ClaudeHarnessRequest>
  setup?: Partial<ClaudeRunSetup>
  options?: Pick<ClaudeHarnessOptions, 'metricsRoot' | 'turn'>
  wrapHarness?: (run: ClaudeTurn) => ClaudeTurn
}

/** One run on a fake claude, with everything the harness hands back. */
function launch(t: TestContext, { settings = SETTINGS, request = {}, setup = {}, options = {}, wrapHarness }: Launch = {}) {
  const home = temporaryDirectory(t)
  const fake = new FakeClaude()
  const spawned: { command: string; args: string[]; options: Line }[] = []
  const signals: string[] = []
  const events: Line[] = []
  let send: Parameters<NonNullable<ClaudeHarnessOptions['onReady']>>[0] | undefined
  let child: ClaudeChild | undefined
  const run: ClaudeHarnessRequest = {
    id: RUN_ID,
    cwd: join(home, 'project'),
    prompt: 'Fix the flaky cache test.',
    sessionFile: join(home, 'jobs', `${RUN_ID}.jsonl`),
    effort: 'minimal',
    purpose: 'work-do',
    ...request,
  }
  const spawnProcess = ((command: string, args: string[], options: Line) => {
    spawned.push({ command, args, options })
    return fake
  }) as unknown as typeof spawn
  const launchHarness: ClaudeTurn = (request, options) => runClaudeHarness(request, options, {
    claude: '/opt/claude/bin/claude',
    settings,
    title: TITLE,
    directions: DIRECTIONS,
    ask: async () => undefined,
    spawnProcess,
    env: { PATH: '/usr/bin:/bin', HOME: '/Users/someone' },
    signalGroup: (_child, signal) => {
      signals.push(signal)
      fake.onSignal(signal)
    },
    stopMs: 20,
    killMs: 80,
    askRetryMs: 5,
    askGiveUpMs: 200,
    ...setup,
  })
  const finished = (wrapHarness?.(launchHarness) ?? launchHarness)(run, {
    ...options,
    onEvent: (event) => events.push(event),
    onReady: (given) => (send = given),
    onControl: (given) => (child = given),
  })
  return { fake, spawned, signals, events, finished, request: run, send: () => send, child: () => child }
}

const init = (session = RUN_ID) => ({ type: 'system', subtype: 'init', session_id: session, cwd: '/work', model: MODEL, tools: ['Bash', 'Edit'], permissionMode: 'default' })
test('only this Claude session’s own runtime metadata reaches its display', async (t) => {
  const bindings: unknown[] = []
  const { fake, finished } = launch(t, { request: { effort: 'max' }, setup: { onBinding: (model, effort) => bindings.push([model, effort]) } })
  const response = { type: 'assistant', session_id: RUN_ID, effort: 'max', perTurnEffort: 'medium', message: { role: 'assistant', model: 'claude-opus-5-5', content: [] } }
  fake.print(init('another-session'), { ...response, parent_tool_use_id: 'helper' }, { ...response, isReplay: true })
  assert.deepEqual(bindings, [])
  fake.print(init(), response)
  fake.exit(0)
  await finished
  assert.deepEqual(bindings, [[MODEL, null], ['claude-opus-5-5', 'medium']])
})

const usage = (input: number, output: number, cacheWrite = 0, cacheRead = 0) => ({ input_tokens: input, output_tokens: output, cache_creation_input_tokens: cacheWrite, cache_read_input_tokens: cacheRead })
const result = (text: string, more: Line = {}) => ({ type: 'result', subtype: 'success', is_error: false, result: text, session_id: RUN_ID, total_cost_usd: 0.01, ...more })
const replay = (text: string) => ({ type: 'user', message: { role: 'user', content: [{ type: 'text', text }] }, parent_tool_use_id: null, session_id: RUN_ID, isReplay: true })
const userLine = (text: string, session = RUN_ID) => ({ type: 'user', message: { role: 'user', content: [{ type: 'text', text }] }, parent_tool_use_id: null, session_id: session })
const withoutUuid = ({ uuid, ...line }: Line) => {
  assert.match(uuid, UUID, 'each message names itself, so Claude can acknowledge it')
  return line
}
const canUseTool = (id: string, tool: string, input: Line) => ({ type: 'control_request', request_id: id, request: { subtype: 'can_use_tool', tool_name: tool, input, tool_use_id: `toolu_${id}` } })
const answerTo = (lines: Line[], id: string) => lines.find((line) => line.type === 'control_response' && line.response?.request_id === id)

test('claude starts through taskpolicy at utility priority on macOS, and plainly elsewhere, as the same process with its pipes', async (t) => {
  const home = temporaryDirectory(t)
  const claude = join(home, 'claude')
  const said = join(home, 'said')
  // A stand-in for claude: it says its process id and priority, then reads its input until it is ended.
  writeFileSync(claude, `#!/bin/sh\necho "$$ $(ps -o pri= -p $$)" > '${said}'\nexec cat > /dev/null\n`, { mode: 0o755 })
  const cwd = join(home, 'project')
  mkdirSync(cwd)
  const signalled: { args: string[]; pid: number | undefined }[] = []
  let control: ClaudeChild | undefined
  const finished = runClaudeHarness({ id: RUN_ID, cwd, prompt: 'Fix it.', sessionFile: join(home, 'jobs', 'run.jsonl'), effort: 'high' }, { onControl: (given) => (control = given) }, {
    claude,
    settings: SETTINGS,
    title: TITLE,
    directions: DIRECTIONS,
    ask: async () => undefined,
    env: { PATH: '/usr/bin:/bin' },
    signalGroup: (child, signal) => {
      signalled.push({ args: child.spawnargs, pid: child.pid })
      process.kill(-child.pid!, signal)
    },
  })
  await until(() => existsSync(said) && readFileSync(said, 'utf8').trim().includes(' '), 'claude to start')
  control!.terminate()
  await finished
  const [pid, priority] = readFileSync(said, 'utf8').trim().split(/\s+/)
  assert.equal(Number(pid), signalled[0]?.pid, 'the process started is claude itself, and its group is the one signalled')
  if (process.platform !== 'darwin') return assert.equal(signalled[0]?.args[0], claude)
  assert.deepEqual(signalled[0]?.args.slice(0, 4), ['/usr/sbin/taskpolicy', '-c', 'utility', claude])
  assert.equal(priority, execFileSync('/usr/sbin/taskpolicy', ['-c', 'utility', '/bin/sh', '-c', 'ps -o pri= -p $$'], { encoding: 'utf8' }).trim())
})

test("a claude named bare is found on the run's PATH and lowered too, and one found nowhere fails to start as before", async (t) => {
  const home = temporaryDirectory(t)
  const bin = join(home, 'bin')
  const said = join(home, 'said')
  const cwd = join(home, 'project')
  mkdirSync(bin)
  mkdirSync(cwd)
  writeFileSync(join(bin, 'claude-standin'), `#!/bin/sh\necho started > '${said}'\nexec cat > /dev/null\n`, { mode: 0o755 })
  const request = { id: RUN_ID, cwd, prompt: 'Fix it.', sessionFile: join(home, 'jobs', 'run.jsonl'), effort: 'high' }
  const setup = { settings: SETTINGS, title: TITLE, directions: DIRECTIONS, ask: async () => undefined }

  const signalled: string[][] = []
  let control: ClaudeChild | undefined
  const finished = runClaudeHarness(request, { onControl: (given) => (control = given) }, {
    ...setup,
    claude: 'claude-standin',
    env: { PATH: `${bin}:/usr/bin:/bin` },
    signalGroup: (child, signal) => {
      signalled.push(child.spawnargs)
      process.kill(-child.pid!, signal)
    },
  })
  await until(() => existsSync(said), 'claude to start')
  control!.terminate()
  await finished
  assert.deepEqual(signalled[0]?.slice(0, 4), process.platform === 'darwin' ? ['/usr/sbin/taskpolicy', '-c', 'utility', 'claude-standin'] : ['claude-standin', '-p', '--input-format', 'stream-json'])

  const nowhere = await runClaudeHarness(request, {}, { ...setup, claude: 'claude-nowhere', env: { PATH: `${bin}:/usr/bin:/bin` } })
  assert.equal(nowhere.error, 'Claude Code could not start: there is no program at claude-nowhere.')
})

test("starts claude headless with the run's settings", async (t) => {
  const run = launch(t, { setup: { env: { PATH: '/usr/bin:/bin', HOME: '/Users/someone', CLAUDECODE: '1', CLAUDE_CODE_ENTRYPOINT: 'cli' } } })
  await until(() => run.fake.written.length === 1 && run.send(), 'the prompt')
  const [{ command, args, options }] = run.spawned as [(typeof run.spawned)[number]]
  assert.equal(command, '/opt/claude/bin/claude')
  assert.deepEqual(args, [
    '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-partial-messages', '--replay-user-messages',
    '--permission-prompt-tool', 'stdio', '--permission-mode', 'default', '--session-id', RUN_ID, '--append-system-prompt', DIRECTIONS,
    '--model', 'sonnet', '--effort', 'low',
  ])
  assert.equal(options.cwd, run.request.cwd)
  assert.equal(options.detached, true, 'its own process group, so a signal reaches Claude and what it starts in that group')
  assert.deepEqual(options.stdio, ['pipe', 'pipe', 'pipe'])
  assert.deepEqual(options.env, { PATH: '/usr/bin:/bin', HOME: '/Users/someone', CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS: '1' }, 'ask for session state without inheriting a parent Claude session')
  assert.deepEqual(withoutUuid(run.fake.written[0]!), userLine('Fix the flaky cache test.'))
  run.fake.print(init(), result('Done.'))
  run.fake.exit(0)
  assert.equal((await run.finished).status, 'completed')

  const argsOf = async (settings: ClaudeCodeSettings, request: Partial<ClaudeHarnessRequest> = {}) => {
    const other = launch(t, { settings, request })
    await until(() => other.fake.written.length === 1, 'the prompt')
    other.fake.exit(0)
    await other.finished
    return { args: other.spawned[0]!.args, first: other.fake.written[0]! }
  }
  const all = await argsOf({ ...SETTINGS, model: 'default', effort: 'max', permissions: 'all' })
  assert.deepEqual(all.args.slice(10), ['--permission-mode', 'bypassPermissions', '--session-id', RUN_ID, '--append-system-prompt', DIRECTIONS, '--effort', 'max'], "the account's default model passes no --model")
  assert.deepEqual((await argsOf({ ...SETTINGS, permissions: 'auto' }, { effort: 'xhigh' })).args.slice(10, 12), ['--permission-mode', 'auto'])
  assert.deepEqual((await argsOf({ ...SETTINGS, permissions: 'edits' }, { effort: 'xhigh' })).args.slice(-4), ['--model', 'sonnet', '--effort', 'xhigh'])
  assert.deepEqual((await argsOf(SETTINGS, { effort: 'off' })).args.slice(-2), ['--effort', 'low'])
  assert.deepEqual((await argsOf(SETTINGS, { effort: 'max' })).args.slice(-2), ['--effort', 'max'], "a tier at max runs at Claude Code's own max")
  assert.deepEqual((await argsOf(SETTINGS, { effort: 'unheard-of' })).args.slice(-2), ['--model', 'sonnet'], 'an effort Claude has no word for passes none')

  const named = await argsOf(SETTINGS, { id: 'routine:daily-notes:2026-11-12' })
  const session = named.args[named.args.indexOf('--session-id') + 1]!
  assert.match(session, UUID, 'a run id that is no session id gets a fresh one')
  assert.equal(named.first.session_id, session)
})

test('a run given Claude in Chrome starts with --chrome, and a run without it never does', async (t) => {
  const argsOf = async (setup: Partial<ClaudeRunSetup>) => {
    const run = launch(t, { setup })
    await until(() => run.fake.written.length === 1, 'the prompt')
    run.fake.exit(0)
    await run.finished
    return run.spawned[0]!.args
  }

  const withChrome = await argsOf({ chrome: true })
  const unset = await argsOf({})
  const turnedOff = await argsOf({ chrome: false })

  assert.equal(withChrome.filter((arg) => arg === '--chrome').length, 1)
  assert.deepEqual(withChrome.filter((arg) => arg !== '--chrome'), unset, 'the flag is all that changes')
  assert.ok(!unset.includes('--chrome'))
  assert.deepEqual(turnedOff, unset)
})

test('a run on Claude Code given the integration MCP bridge passes --mcp-config via a private file and releases its token on exit', async (t) => {
  const { existsSync, readFileSync, statSync } = await import('node:fs')
  const { dirname } = await import('node:path')
  const { AntigravityMcpBridge } = await import('../src/antigravity/mcp-bridge.ts')
  const bridge = new AntigravityMcpBridge(() => ({
    tools: () => [{ name: 'browser_run', description: 'Browser', parameters: { type: 'object', properties: {} } }],
    callTool: async () => ({ text: 'ok' }),
    hookedTools: () => [],
    beforeTool: async () => null,
    afterTool: async () => null,
    workflowFolders: () => [],
  }))
  t.after(() => bridge.close())

  const run = launch(t, { setup: { mcp: bridge, durable: true, runId: 'hobkin:1234abcd:1' } })
  await until(() => run.fake.written.length === 1, 'the prompt')
  const args = run.spawned[0]!.args
  const flagIndex = args.indexOf('--mcp-config')
  assert.ok(flagIndex >= 0, 'expected --mcp-config argument')
  const configPath = args[flagIndex + 1]!
  assert.equal(configPath.includes('HOBKIN_MCP_TOKEN'), false, 'MCP token must not appear in argv')
  assert.equal(existsSync(configPath), true, 'MCP config file must exist while Claude runs')
  assert.equal(statSync(configPath).mode & 0o777, 0o600, 'MCP config file must be owner-only (0600)')
  assert.equal(statSync(dirname(configPath)).mode & 0o777, 0o700, 'MCP config directory must be 0700')
  const config = JSON.parse(readFileSync(configPath, 'utf8')) as { mcpServers: { hobkin: { env: Record<string, string> } } }
  const { HOBKIN_MCP_URL: url, HOBKIN_MCP_TOKEN: token } = config.mcpServers.hobkin.env
  assert.ok(url && token)
  assert.equal(args.some((arg) => arg.includes(token)), false, 'raw MCP token must never appear in process argv')

  // Token is live while the run is active.
  const active = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify({ method: 'tools/list' }),
  })
  assert.equal(active.status, 200)

  run.fake.stderr.write('Error: Authorization: Bearer sk-ant-secret1234567890123456 token=supersecret999\n')
  run.fake.exit(1)
  const outcome = await run.finished
  assert.equal(outcome.status, 'failed')
  assert.equal(outcome.error?.includes('sk-ant-secret1234567890123456'), false, 'stderr API key must be redacted')
  assert.equal(outcome.error?.includes('supersecret999'), false, 'stderr token value must be redacted')
  assert.equal(existsSync(configPath), false, 'MCP config file must be deleted on exit')
  assert.equal(existsSync(dirname(configPath)), false, 'MCP config temp directory must be deleted on exit')

  // Token is released once the Claude run ends.
  const closed = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify({ method: 'tools/list' }),
  })
  assert.equal(closed.status, 401)
})

test('a message reaches Claude and its receipt follows', async (t) => {
  const run = launch(t)
  await until(() => run.send(), 'the run to take messages')
  run.fake.print(init())
  assert.deepEqual(await run.send()!('[hobkin-note:7d1f]\nAlso update the README.'), { disposition: 'queued' })
  await until(() => run.fake.written.length === 2, 'the message on stdin')
  assert.deepEqual(withoutUuid(run.fake.written[1]!), userLine('[hobkin-note:7d1f]\nAlso update the README.'))

  // Claude takes it in. The receipt is what Hobkin's runner matches a note by: a user message with exactly the text sent.
  run.fake.print(replay('[hobkin-note:7d1f]\nAlso update the README.'))
  await until(() => run.events.some((event) => event.type === 'message_end' && event.message.role === 'user'), 'the receipt')
  assert.deepEqual(run.events.find((event) => event.message?.role === 'user'), {
    type: 'message_end',
    message: { role: 'user', content: [{ type: 'text', text: '[hobkin-note:7d1f]\nAlso update the README.' }] },
  })

  // The first result ends the run's taking messages, and its input closes, so Claude finishes and exits.
  run.fake.print(result('Done, README included.'))
  await until(() => run.fake.inputClosed, 'the input to close')
  await assert.rejects(run.send()!('One more thing.'), (error: Error & { notQueued?: boolean }) => error.notQueued === true && error.message === 'That check has finished.')
  run.fake.exit(0)
  const ended = await run.finished
  assert.equal(ended.status, 'completed')
  assert.equal(ended.text, 'Done, README included.')
})

const INTERRUPTED = { type: 'user', message: { role: 'user', content: [{ type: 'text', text: '[Request interrupted by user]' }] }, parent_tool_use_id: null, session_id: RUN_ID }
const interruptedTurn = () => result('', { subtype: 'error_during_execution', is_error: true })

test('a message sent to interrupt stops the turn under way and is what Claude takes next, and the run goes on taking messages', async (t) => {
  const run = launch(t)
  await until(() => run.send(), 'the run to take messages')
  run.fake.print(init())

  await run.send()!('[hobkin-note:9a2c]\nStop. Do this instead.', undefined, 'interrupt')
  await until(() => run.fake.written.length === 3, 'the interrupt and the message on stdin')
  const [, interrupt, message] = run.fake.written
  assert.deepEqual(interrupt, { type: 'control_request', request_id: interrupt!.request_id, request: { subtype: 'interrupt' } })
  assert.deepEqual(withoutUuid(message!).message.content, [{ type: 'text', text: '[hobkin-note:9a2c]\nStop. Do this instead.' }])

  // Claude ends the turn it was on with a result of its own. That is not the run's end: its message is still to come.
  run.fake.print(INTERRUPTED, interruptedTurn())
  await delay(30)
  assert.equal(run.fake.inputClosed, false, 'the input stays open for the message that interrupted')
  await run.send()!('And the changelog.')
  await until(() => run.fake.written.length === 4, 'a message sent after it')

  // Claude takes the message, named by the id it was sent with. The turn it starts ends the run's taking messages.
  run.fake.print({ ...replay('[hobkin-note:9a2c]\nStop. Do this instead.'), uuid: message!.uuid })
  await until(() => run.events.some((event) => event.type === 'message_end' && event.message.role === 'user'), 'the receipt')
  run.fake.print(result('Did that instead.'))
  await until(() => run.fake.inputClosed, 'the input to close')
  run.fake.exit(0)
  const ended = await run.finished
  assert.equal(ended.status, 'completed')
  assert.equal(ended.text, 'Did that instead.')
})

test('a trailing idle event after Claude replays an interrupting message does not close input prematurely', async (t) => {
  const run = launch(t)
  const state = (s: string) => ({ type: 'system', subtype: 'session_state_changed', session_id: RUN_ID, state: s })
  await until(() => run.send(), 'the run to take messages')
  run.fake.print(init(), state('running'))

  await run.send()!('[hobkin-note:1111]\nSwitch course.', undefined, 'interrupt')
  await until(() => run.fake.written.length === 3, 'the interrupt and replacement message on stdin')
  const message = run.fake.written[2]!

  // Interrupted turn emits its result while running, Claude replays the replacement message, then a trailing idle arrives.
  run.fake.print(INTERRUPTED, interruptedTurn())
  run.fake.print({ ...replay('[hobkin-note:1111]\nSwitch course.'), uuid: message.uuid })
  run.fake.print(state('idle'))
  await delay(30)
  assert.equal(run.fake.inputClosed, false, 'trailing idle from the interrupted turn must not close input')

  run.fake.print(state('running'), result('Switched course.'), state('idle'))
  await until(() => run.fake.inputClosed, 'input closes once the replacement turn finishes and idles')
  run.fake.exit(0)
  const ended = await run.finished
  assert.equal(ended.status, 'completed')
  assert.equal(ended.text, 'Switched course.')
})

test('a message sent any other way does not stop the turn, and the first result still ends the taking of messages', async (t) => {
  const run = launch(t)
  await until(() => run.send(), 'the run to take messages')
  run.fake.print(init())

  await run.send()!('Also the README.', undefined, 'steer')
  await run.send()!('And then the tests.', undefined, 'follow-up')
  await until(() => run.fake.written.length === 3, 'both messages on stdin')
  assert.deepEqual(run.fake.written.map((line) => line.type), ['user', 'user', 'user'], 'no interrupt goes with them')

  run.fake.print(result('Done.'))
  await until(() => run.fake.inputClosed, 'the input to close')
  run.fake.exit(0)
  assert.equal((await run.finished).status, 'completed')
})

test('a result while Claude is still working leaves the conversation open for steering', async (t) => {
  const run = launch(t)
  const state = (state: string) => ({ type: 'system', subtype: 'session_state_changed', session_id: RUN_ID, state })
  run.fake.print(init(), state('running'), result('Waiting for a helper.'))
  const note = '[hobkin-note:7d1f]\nChange the description.'
  assert.deepEqual(await run.send()!(note), { disposition: 'queued' })
  assert.deepEqual(withoutUuid(run.fake.written.at(-1)!), userLine(note))
  run.fake.print(state('idle')) // The idle event for the result before our note.
  assert.equal(run.fake.inputClosed, false)
  run.fake.print(state('running'), replay(note), result('Changed the description.'))
  assert.equal(run.fake.inputClosed, false)
  run.fake.print(state('idle'))
  await until(() => run.fake.inputClosed)
  run.fake.exit(0)
  const ended = await run.finished
  assert.equal(ended.text, 'Changed the description.')
  assert.equal(ended.earlierReplies?.length, 1)
  assert.equal(ended.earlierReplies?.[0]?.text, 'Waiting for a helper.')
  assert.equal(typeof ended.earlierReplies?.[0]?.at, 'number')
})

test('an interrupting message Claude never takes does not hold the run open for good', async (t) => {
  const run = launch(t, { setup: { interruptTakeMs: 40 } })
  await until(() => run.send(), 'the run to take messages')
  run.fake.print(init())
  await run.send()!('Stop. Do this instead.', undefined, 'interrupt')

  run.fake.print(INTERRUPTED, interruptedTurn())
  await delay(10)
  assert.equal(run.fake.inputClosed, false)
  await until(() => run.fake.inputClosed, 'the input to close once Claude had its time to take the message')
  run.fake.exit(0)
  await run.finished
})

test('taking back what waits writes nothing to Claude, which keeps its own queue, and gives nothing back', async (t) => {
  const run = launch(t)
  await until(() => run.send(), 'the run to take messages')
  run.fake.print(init())
  await run.send()!('Also the README.')
  await until(() => run.fake.written.length === 2, 'the message on stdin')

  const back = await run.send()!(undefined, undefined, 'take-back')
  await delay(20)
  assert.deepEqual(back, { steering: [], followUp: [] })
  assert.equal(run.fake.written.length, 2, 'no message, and none without words')

  run.fake.print(result('Done.'))
  await until(() => run.fake.inputClosed, 'the input to close')
  run.fake.exit(0)
  assert.equal((await run.finished).status, 'completed')
})

test('images the user attached go to Claude as image blocks, and the receipt counts them', async (t) => {
  const chart = { type: 'image' as const, data: 'aW1hZ2U=', mimeType: 'image/png' }
  const block = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'aW1hZ2U=' } }
  const run = launch(t, { request: { images: [chart] } })
  await until(() => run.send(), 'the run to take messages')
  assert.deepEqual(run.fake.written[0]!.message.content, [{ type: 'text', text: 'Fix the flaky cache test.' }, block], 'the first prompt carries its image')

  run.fake.print(init())
  await run.send()!('[hobkin-note:7d1f]\nThis one too.', [chart])
  await until(() => run.fake.written.length === 2, 'the message on stdin')
  assert.deepEqual(run.fake.written[1]!.message.content, [{ type: 'text', text: '[hobkin-note:7d1f]\nThis one too.' }, block])

  // Claude's replay of it says how many images it took, so Hobkin's runner can match the note with its images.
  run.fake.print({ ...replay('[hobkin-note:7d1f]\nThis one too.'), message: { role: 'user', content: [{ type: 'text', text: '[hobkin-note:7d1f]\nThis one too.' }, block] } })
  await until(() => run.events.some((event) => event.type === 'message_end' && event.message.role === 'user'), 'the receipt')
  assert.deepEqual(run.events.find((event) => event.message?.role === 'user')?.message.content, [
    { type: 'text', text: '[hobkin-note:7d1f]\nThis one too.' },
    { type: 'image', mimeType: 'image/png' },
  ])
  run.fake.print(result('Done.'))
  await until(() => run.fake.inputClosed, 'the input to close')
  run.fake.exit(0)
  assert.equal((await run.finished).status, 'completed')
})

test('a finished run reports its text, cost and tokens, and records its usage', async (t) => {
  const run = launch(t)
  await until(() => run.send(), 'the run to start')
  const stream = (event: Line) => ({ type: 'stream_event', event, parent_tool_use_id: null, session_id: RUN_ID })
  const reply = (id: string, block: Line, used: Line) => ({ type: 'assistant', message: { id, role: 'assistant', model: MODEL, content: [block], usage: used }, parent_tool_use_id: null, session_id: RUN_ID })
  run.fake.print(
    init(),
    replay('Fix the flaky cache test.'),
    stream({ type: 'message_start', message: { id: 'msg_1', model: MODEL, usage: usage(12, 1, 3000) } }),
    reply('msg_1', { type: 'tool_use', id: 'toolu_1', name: 'Bash', input: { command: 'npm test' } }, usage(12, 1, 3000)),
    stream({ type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 60 } }),
    { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: '12 passing', is_error: false }] }, parent_tool_use_id: null, session_id: RUN_ID },
    reply('msg_2', { type: 'text', text: 'Fixed: the cache test waits for its writer.' }, usage(25, 40, 0, 3000)),
    result('Fixed: the cache test waits for its writer.', {
      total_cost_usd: 0.0421,
      modelUsage: { [MODEL]: { inputTokens: 37, outputTokens: 100, cacheReadInputTokens: 3000, cacheCreationInputTokens: 3000, costUSD: 0.0421, contextWindow: 200000 } },
    }),
  )
  await until(() => run.fake.inputClosed, 'the input to close')
  run.fake.exit(0)
  const { performance, ...ended } = await run.finished

  // Its timings count each of its two responses once, from their own usage.
  assert.deepEqual([performance?.responses, performance?.input, performance?.output, performance?.cacheRead, performance?.cacheWrite, performance?.estimatedUsd], [
    2,
    { value: 37, state: 'complete' },
    { value: 100, state: 'complete' },
    { value: 3000, state: 'complete' },
    { value: 3000, state: 'complete' },
    { value: 0.0421, state: 'complete' },
  ])
  const tokens = 12 + 3000 + 60 + (25 + 40)
  assert.deepEqual(ended, {
    id: RUN_ID,
    harness: 'claude',
    status: 'completed',
    text: 'Fixed: the cache test waits for its writer.',
    cost: { usd: 0.0421, kind: 'estimate', cumulative: true, sessionId: RUN_ID },
    model: `claude-code/${MODEL}`,
    effort: 'minimal',
    sessionId: RUN_ID,
    freshSession: true,
    tokens,
    // How full its context was at the end (083-context-meter): its last reply's request and output, of its model's window.
    context: { engine: 'claude', tokens: 25 + 3000 + 40, window: 200000, auto: true, sessionCostUsd: 0.0421 },
  })
  // Work's budget, its stall check and its identity check read the run's session as they read a Pi run's.
  assert.deepEqual(sessionUsage(run.request.sessionFile), { tokens, cached: 3000, usd: 0, sessionId: RUN_ID })
  assert.equal(followUsage(run.request.sessionFile).tokens, tokens)
  assert.equal(sessionError(run.request.sessionFile), null)
  assert.equal(statSync(run.request.sessionFile).mode & 0o777, 0o600)
})

test('until its result gives its own window, a run reads the one the last session on its model reported', async (t) => {
  const windows = new ContextWindows(temporaryDirectory(t))
  const own = { engine: 'claude' as const, tokens: 12 + 3000 + 1, window: 200_000, auto: true }
  // An earlier session on its model reported a million.
  windows.reading(MODEL, { ...own, window: 1_000_000 })
  const run = launch(t, { setup: { windows } })
  await until(() => run.send(), 'the run to start')
  const readings = () => run.events.flatMap((event) => (event.type === 'hobkin_context' ? [event.context] : []))
  run.fake.print(
    init(),
    replay('Fix the flaky cache test.'),
    { type: 'stream_event', event: { type: 'message_start', message: { id: 'msg_1', model: MODEL, usage: usage(12, 1, 3000) } }, parent_tool_use_id: null, session_id: RUN_ID },
  )
  await until(() => readings().length, 'the first reading')
  assert.deepEqual(readings(), [{ ...own, window: 1_000_000, windowRemembered: true }])

  run.fake.print(result('Done.', { modelUsage: { [MODEL]: { inputTokens: 12, outputTokens: 1, cacheCreationInputTokens: 3000, contextWindow: 200_000 } } }))
  await until(() => run.fake.inputClosed, 'the input to close')
  run.fake.exit(0)
  const reported = { ...own, sessionCostUsd: 0.01 }
  assert.deepEqual((await run.finished).context, reported, 'its own window replaces the remembered one')
  assert.deepEqual(readings().at(-1), reported)
  assert.deepEqual(windows.reading(MODEL, { ...own, window: null }), { ...own, windowRemembered: true }, 'and the next session on its model starts with it')
})

test("a run Claude ends with an error fails in Claude's words, and its session says so", async (t) => {
  const run = launch(t)
  await until(() => run.send(), 'the run to start')
  const before = Date.now()
  const limit = 'Claude AI usage limit reached. Try again in 30 minutes.'
  run.fake.print(init(), { type: 'result', subtype: 'success', is_error: true, result: limit, session_id: RUN_ID, total_cost_usd: 0 })
  await until(() => run.fake.inputClosed, 'the input to close')
  run.fake.exit(1)
  const ended = await run.finished
  assert.equal(ended.status, 'failed')
  assert.equal(ended.error, limit)
  assert.ok(ended.quota?.resetAt && ended.quota.resetAt >= before + 1800000 && ended.quota.resetAt <= Date.now() + 1800000)
  assert.equal(sessionError(run.request.sessionFile), limit, "Work's usage-limit check reads the provider's words")

  const counted = launch(t)
  await until(() => counted.send(), 'the run to start')
  counted.fake.print(init(), { type: 'result', subtype: 'error_max_turns', is_error: true, session_id: RUN_ID, total_cost_usd: 0.3 })
  await until(() => counted.fake.inputClosed, 'the input to close')
  counted.fake.exit(1)
  const stopped = await counted.finished
  assert.equal(stopped.status, 'failed')
  assert.match(stopped.error!, /error_max_turns/)
  assert.deepEqual(stopped.cost, { usd: 0.3, kind: 'estimate', cumulative: true, sessionId: RUN_ID }, 'what it spent still counts')

  const broke = launch(t)
  await until(() => broke.send(), 'the run to start')
  broke.fake.print(init(), { type: 'result', subtype: 'error_during_execution', is_error: true, errors: ['Hook PreToolUse:Bash failed: exit 2'], session_id: RUN_ID })
  await until(() => broke.fake.inputClosed, 'the input to close')
  broke.fake.exit(1)
  assert.equal((await broke.finished).error, 'Hook PreToolUse:Bash failed: exit 2')
})

test('Claude quota resume pins the observed slug and uses rejected rate-limit metadata only on terminal failure', async t => {
  const resetsAt = Math.floor(Date.now() / 1000) + 600
  const rejected = { type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt }, session_id: RUN_ID }
  for (const [text, failed, limited] of [
    ["You've hit your limit", true, true], ['Discussing rate limits', false, false], ['Limit', true, true],
    ['Invalid API key', true, false], ['Hook PreToolUse:Bash failed: exit 2', true, false],
  ] as const) {
    const run = launch(t, { request: { resume: RUN_ID, quotaSession: RUN_ID, quotaModel: MODEL } })
    await until(() => run.send())
    const args = run.spawned[0]!.args
    assert.equal(args[args.indexOf('--resume') + 1], RUN_ID)
    assert.equal(args[args.indexOf('--model') + 1], MODEL)
    run.fake.print(init(), rejected, result(text, { is_error: failed }))
    await until(() => run.fake.inputClosed)
    run.fake.exit(failed ? 1 : 0)
    const ended = await run.finished
    assert.deepEqual(ended.quota, limited ? { resetAt: resetsAt * 1000 } : undefined)
  }
})

test('stop interrupts and ends the run, and force kills it', async (t) => {
  // A Claude that takes the interrupt and goes: no signal is needed.
  const polite = new AbortController()
  const quick = launch(t, { request: { signal: polite.signal }, setup: { stopMs: 1000, killMs: 2000 } })
  await until(() => quick.send(), 'the run to start')
  quick.fake.print(init())
  polite.abort()
  await until(() => quick.fake.inputClosed, 'the input to close')
  assert.deepEqual(quick.fake.written.at(-1), { type: 'control_request', request_id: quick.fake.written.at(-1)!.request_id, request: { subtype: 'interrupt' } })
  assert.equal(typeof quick.fake.written.at(-1)!.request_id, 'string')
  quick.fake.print({ type: 'result', subtype: 'error_during_execution', is_error: true, session_id: RUN_ID })
  quick.fake.exit(0)
  assert.equal((await quick.finished).status, 'interrupted')
  assert.deepEqual(quick.signals, [])
  await assert.rejects(quick.send()!('Too late.'), (error: Error & { notQueued?: boolean }) => error.notQueued === true)

  // One that does not go is ended: SIGTERM after a grace, then SIGKILL.
  const stop = new AbortController()
  const stubborn = launch(t, { request: { signal: stop.signal } })
  stubborn.fake.onSignal = (signal) => signal === 'SIGKILL' && stubborn.fake.exit(null, 'SIGKILL')
  await until(() => stubborn.send(), 'the run to start')
  stubborn.fake.print(init())
  const stoppedAt = Date.now()
  stop.abort()
  const ended = await stubborn.finished
  assert.equal(ended.status, 'interrupted')
  assert.deepEqual(stubborn.signals, ['SIGTERM', 'SIGKILL'])
  assert.ok(Date.now() - stoppedAt >= 70, 'SIGKILL waits for its own time, well past the grace before SIGTERM')

  // Force sends SIGTERM at once, which Claude takes to end the Bash commands it runs in groups of their own, and SIGKILL after a short grace.
  const forced = launch(t, { setup: { forceGraceMs: 30 } })
  forced.fake.onSignal = (signal) => signal === 'SIGKILL' && forced.fake.exit(null, 'SIGKILL')
  await until(() => forced.child(), 'the control handle')
  forced.fake.print(init())
  forced.child()!.force()
  assert.deepEqual(forced.signals, ['SIGTERM'])
  assert.deepEqual(await forced.child()!.closed, { code: null, signal: 'SIGKILL' })
  assert.deepEqual(forced.signals, ['SIGTERM', 'SIGKILL'])
  assert.equal((await forced.finished).status, 'interrupted')

  // One that goes on SIGTERM is not signalled again: its group id may be another's by then.
  const obliging = launch(t, { setup: { forceGraceMs: 30 } })
  await until(() => obliging.child(), 'the control handle')
  obliging.child()!.force()
  assert.equal((await obliging.finished).status, 'interrupted')
  await delay(60)
  assert.deepEqual(obliging.signals, ['SIGTERM'])

  // Terminate asks the group to end.
  const terminated = launch(t)
  await until(() => terminated.child(), 'the control handle')
  terminated.child()!.terminate()
  await terminated.finished
  assert.deepEqual(terminated.signals, ['SIGTERM'])

  // A run stopped before it starts never starts.
  const early = new AbortController()
  early.abort()
  const never = launch(t, { request: { signal: early.signal } })
  assert.deepEqual(await never.finished, {
    id: RUN_ID,
    harness: 'claude',
    status: 'interrupted',
    text: '',
    cost: null,
    model: 'claude-code/sonnet',
    effort: 'minimal',
    sessionId: null,
    freshSession: true,
    error: 'Cancelled before dispatch.',
  })
  assert.deepEqual(never.spawned, [])

  // With its own times, a Claude that ignores the stop is gone within the five seconds a stop has.
  const ignored = new AbortController()
  const deaf = launch(t, { request: { signal: ignored.signal }, setup: { stopMs: undefined, killMs: undefined } })
  deaf.fake.onSignal = (signal) => signal === 'SIGKILL' && deaf.fake.exit(null, 'SIGKILL')
  await until(() => deaf.send(), 'the run to start')
  t.mock.timers.enable({ apis: ['setTimeout'] })
  ignored.abort()
  t.mock.timers.tick(1999)
  assert.deepEqual(deaf.signals, [])
  t.mock.timers.tick(1)
  assert.deepEqual(deaf.signals, ['SIGTERM'], 'SIGTERM two seconds after the stop')
  t.mock.timers.tick(1999)
  assert.deepEqual(deaf.signals, ['SIGTERM'])
  t.mock.timers.tick(1)
  assert.deepEqual(deaf.signals, ['SIGTERM', 'SIGKILL'], 'SIGKILL at four')
  assert.equal((await deaf.finished).status, 'interrupted')
  t.mock.timers.reset()
})

test('a claude that cannot start fails the run with its reason', async (t) => {
  // A program that is not there. Nothing starts.
  const home = temporaryDirectory(t)
  const missing = join(home, 'no-claude-here', 'claude')
  const cwd = join(home, 'project')
  mkdirSync(cwd)
  let controlled = false
  const signals: string[] = []
  const request = { id: RUN_ID, cwd, prompt: 'Fix it.', sessionFile: join(home, 'jobs', 'run.jsonl'), effort: 'high' }
  const nowhere = await runClaudeHarness(request, { onControl: () => (controlled = true) }, {
    claude: missing,
    settings: SETTINGS,
    title: TITLE,
    directions: DIRECTIONS,
    ask: async () => undefined,
    env: { PATH: '/usr/bin:/bin' },
    signalGroup: (_child, signal) => signals.push(signal),
  })
  assert.equal(nowhere.status, 'failed')
  assert.equal(nowhere.error, `Claude Code could not start: there is no program at ${missing}.`)
  assert.equal(nowhere.sessionId, null)
  assert.equal(controlled, false)
  assert.deepEqual(signals, [])

  // One that quits before it finishes says why, in its own last words.
  const quits = launch(t)
  await until(() => quits.send(), 'the run to start')
  quits.fake.stderr.write('Invalid API key · Please run /login\n')
  quits.fake.exit(1)
  const quit = await quits.finished
  assert.equal(quit.status, 'failed')
  assert.equal(quit.error, 'Claude Code exited with code 1 before finishing: Invalid API key · Please run /login')

  // After its session began, the session records it too.
  const begun = launch(t)
  await until(() => begun.send(), 'the run to start')
  begun.fake.print(init())
  await until(() => statSync(begun.request.sessionFile, { throwIfNoEntry: false }), 'the session file')
  begun.fake.exit(null, 'SIGSEGV')
  const crashed = await begun.finished
  assert.equal(crashed.error, 'Claude Code was ended by SIGSEGV before finishing.')
  assert.equal(sessionError(begun.request.sessionFile), crashed.error)
  assert.equal(sessionUsage(begun.request.sessionFile).sessionId, RUN_ID)
})

test('what Claude prints is bounded: an outsized record is left out and the run goes on', async (t) => {
  const run = launch(t)
  await until(() => run.send(), 'the run to start')
  const reply = (id: string, text: string) => ({ type: 'assistant', message: { id, role: 'assistant', model: MODEL, content: [{ type: 'text', text }], usage: usage(1, 1) }, parent_tool_use_id: null, session_id: RUN_ID })
  run.fake.print(init(), reply('msg_big', 'x'.repeat(9 * 1024 * 1024)), reply('msg_ok', 'Still here.'))
  run.fake.stderr.write(`${'noise\n'.repeat(2000)}the last words`)
  run.fake.exit(1)
  const ended = await run.finished
  const said = run.events.filter((event) => event.type === 'message_end').map((event) => event.message.content[0].text)
  assert.deepEqual(said, ['Still here.'])
  assert.ok(ended.error!.endsWith('the last words') && ended.error!.length < 1600, 'only the end of what it printed to stderr')
})

test("Claude's questions and permission prompts are answered on the sheet one at a time", async (t) => {
  const asks: { request: AskRequest; signal: AbortSignal | undefined; answer: (value: QuestionAnswer) => void }[] = []
  // As the sheet does, a question withdrawn while it is up resolves as put off.
  const ask: Ask = (request, signal) => new Promise((answer) => {
    asks.push({ request, signal, answer })
    signal?.addEventListener('abort', () => answer(null), { once: true })
  })
  const run = launch(t, { setup: { ask } })
  await until(() => run.send(), 'the run to start')
  run.fake.print(init(), canUseTool('req-1', 'Bash', { command: 'npm test' }), canUseTool('req-2', 'Edit', { file_path: '/work/a.ts', old_string: 'a', new_string: 'b' }))
  await until(() => asks.length === 1, 'the first question')
  await delay(20)
  assert.equal(asks.length, 1, 'one question at a time')
  assert.deepEqual([asks[0]!.request.question, asks[0]!.request.from], ['Run `npm test`?', TITLE])

  asks[0]!.answer('allow')
  await until(() => answerTo(run.fake.written, 'req-1'), 'the answer to Claude')
  assert.deepEqual(answerTo(run.fake.written, 'req-1'), {
    type: 'control_response',
    response: { subtype: 'success', request_id: 'req-1', response: { behavior: 'allow', updatedInput: { command: 'npm test' } } },
  })

  // Claude withdraws the next: it leaves the sheet and nothing goes back.
  await until(() => asks.length === 2, 'the second question')
  run.fake.print({ type: 'control_cancel_request', request_id: 'req-2' })
  await until(() => asks[1]!.signal?.aborted, 'the question to be withdrawn')

  // A request this host does not serve is refused at once, so Claude never waits on it.
  run.fake.print({ type: 'control_request', request_id: 'req-3', request: { subtype: 'mcp_message', server_name: 'tracker', message: {} } })
  await until(() => answerTo(run.fake.written, 'req-3'), 'the refusal')
  assert.deepEqual(answerTo(run.fake.written, 'req-3'), { type: 'control_response', response: { subtype: 'error', request_id: 'req-3', error: 'Unsupported control request: mcp_message' } })
  assert.equal(answerTo(run.fake.written, 'req-2'), undefined)

  // Once the run takes nothing more, a question still up goes away: its answer could not reach Claude.
  run.fake.print(canUseTool('req-4', 'Bash', { command: 'git push' }))
  await until(() => asks.length === 3, 'the third question')
  run.fake.print(result('Done.'))
  await until(() => asks[2]!.signal?.aborted, 'the last question to go')
  run.fake.exit(0)
  assert.equal((await run.finished).status, 'completed')
  assert.equal(answerTo(run.fake.written, 'req-4'), undefined)
})

test('an admitted Work run updates its PR note and check memory without a Claude question', async (t) => {
  const root = temporaryDirectory(t)
  const scheduleId = 'work.finances.do'
  const ownFolder = join(root, 'checks', scheduleId)
  const own = join(ownFolder, 'memory.md')
  const otherFolder = join(root, 'checks', 'work.another.do')
  const other = join(otherFolder, 'memory.md')
  mkdirSync(ownFolder, { recursive: true })
  mkdirSync(otherFolder, { recursive: true })
  writeFileSync(other, 'Leave this alone.\n')
  const notes = join(root, 'work', 'finances', 'prs')
  const note = join(notes, 'd32623.md')
  const sibling = join(notes, 'fed123.md')
  mkdirSync(notes, { recursive: true })
  writeFileSync(sibling, 'Other item.\n')
  const controller = new AbortController()
  const admission = { id: 'work:finances:do:fixture', harnessId: RUN_ID, kind: 'background', status: 'running', scheduleId,
    work: { lane: 'do', slug: 'finances', item: 'd32623', descriptionItem: 'd32623' } }
  const app = new HobkinApplication() as HobkinApplication & { ownedHarness(run: ClaudeTurn): ClaudeTurn }
  Object.assign(app, {
    config: {},
    runTitle: () => undefined,
    runtime: {
      directory: root,
      runIndex: async () => ({ runs: { [admission.id]: admission } }),
      active: new Map([[admission.id, { request: admission, admitted: true, controller }]]),
      ownedLifecycle: { register: () => ({ cancel: async () => {} }) },
      bindHarness: () => {},
    },
  })
  const asks: string[] = []
  const run = launch(t, {
    wrapHarness: app.ownedHarness.bind(app),
    request: { signal: controller.signal },
    setup: { ask: async ({ question }) => { asks.push(question); return 'deny' } },
  })
  t.after(async () => { run.fake.exit(0); await run.finished })
  await until(() => run.fake.written.length > 0, 'the first prompt')
  run.fake.print(init())
  const permission = async (id: string, tool: string, input: Line, envelope = {}) => {
    run.fake.print({ ...canUseTool(id, tool, input), ...envelope })
    await until(() => answerTo(run.fake.written, id), `${tool} permission response`)
    return answerTo(run.fake.written, id)?.response.response
  }

  // The fake CLI performs the native write only after the actual stream-json permission reply allows it.
  const write = { file_path: own, content: 'Checkpoint.\n' }
  const allowed = await permission('create', 'Write', write)
  assert.deepEqual(allowed, { behavior: 'allow', updatedInput: write })
  writeFileSync(allowed.updatedInput.file_path, allowed.updatedInput.content)
  const edit = { file_path: own, old_string: 'Checkpoint.', new_string: 'New checkpoint.' }
  const edited = await permission('edit', 'Edit', edit)
  assert.deepEqual(edited, { behavior: 'allow', updatedInput: edit })
  writeFileSync(edited.updatedInput.file_path, readFileSync(own, 'utf8').replace(edited.updatedInput.old_string, edited.updatedInput.new_string))
  assert.equal(readFileSync(own, 'utf8'), 'New checkpoint.\n')
  const description = { file_path: note, content: '# Skipping a weekly goal step fails when the next day is a break\n' }
  const described = await permission('create-note', 'Write', description)
  assert.deepEqual(described, { behavior: 'allow', updatedInput: description })
  writeFileSync(described.updatedInput.file_path, described.updatedInput.content)
  const noteEdit = { file_path: note, old_string: 'fails', new_string: 'works' }
  const updatedNote = await permission('edit-note', 'Edit', noteEdit)
  assert.deepEqual(updatedNote, { behavior: 'allow', updatedInput: noteEdit })
  writeFileSync(updatedNote.updatedInput.file_path, readFileSync(note, 'utf8').replace(updatedNote.updatedInput.old_string, updatedNote.updatedInput.new_string))
  assert.match(readFileSync(note, 'utf8'), /works/)
  assert.deepEqual(asks, [])

  assert.equal((await permission('helper', 'Edit', noteEdit, { parent_tool_use_id: 'a-native-helper' })).behavior, 'deny')
  assert.equal((await permission('wrong-session', 'Edit', noteEdit, { session_id: 'another-session' })).behavior, 'deny')
  assert.equal((await permission('cross-item', 'Write', { ...description, file_path: sibling })).behavior, 'deny')
  assert.equal((await permission('alias', 'Write', { ...description, file_path: `${notes}/./d32623.md` })).behavior, 'deny')
  assert.equal((await permission('cross-check', 'Write', { ...write, file_path: other })).behavior, 'deny')
  assert.equal((await permission('log', 'Write', { ...write, file_path: join(ownFolder, 'log.md') })).behavior, 'deny')
  assert.equal((await permission('shell', 'Bash', { command: 'pwd' })).behavior, 'deny')
  rmSync(own)
  symlinkSync(other, own)
  assert.equal((await permission('symlink', 'Write', write)).behavior, 'deny')
  rmSync(note)
  symlinkSync(sibling, note)
  assert.equal((await permission('linked-note', 'Edit', noteEdit)).behavior, 'deny')
  assert.deepEqual(asks, [`Change ${note}?`, `Change ${note}?`, `Change ${sibling}?`, `Change ${notes}/./d32623.md?`, `Change ${other}?`, `Change ${join(ownFolder, 'log.md')}?`, 'Run `pwd`?', `Change ${own}?`, `Change ${note}?`])
  assert.equal(readFileSync(other, 'utf8'), 'Leave this alone.\n')
  assert.equal(readFileSync(sibling, 'utf8'), 'Other item.\n')
  run.fake.print(result('Done.'))
  run.fake.exit(0)
  assert.equal((await run.finished).status, 'completed')
})

/** Every event in Hobkin's event log under a data root, without the time it was written. */
function loggedEvents(root: string): Line[] {
  const folder = join(root, 'runtime', 'events')
  return readdirSync(folder).flatMap((file) => readFileSync(join(folder, file), 'utf8').trim().split('\n').map((line) => {
    const { at, ...event } = JSON.parse(line)
    assert.ok(Number.isFinite(Date.parse(at)))
    return event
  }))
}

test("a turn's timings come back on its result and go once into Hobkin's event log", async (t) => {
  const root = temporaryDirectory(t)
  const since = Date.now() - 50
  const run = launch(t, { options: { metricsRoot: root, turn: { since, origin: 'window', kind: 'main', marks: { host: since + 10, admitted: since + 40 } } } })
  await until(() => run.send(), 'the prompt')
  const stream = (event: Line) => ({ type: 'stream_event', event, parent_tool_use_id: null, session_id: RUN_ID })
  run.fake.print(
    init(),
    replay('Fix the flaky cache test.'),
    stream({ type: 'message_start', message: { id: 'msg_1', model: MODEL, usage: usage(12, 1) } }),
    stream({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }),
    stream({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Fixed.' } }),
    { type: 'assistant', message: { id: 'msg_1', role: 'assistant', model: MODEL, content: [{ type: 'text', text: 'Fixed.' }], usage: usage(12, 1) }, parent_tool_use_id: null, session_id: RUN_ID },
    stream({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 8 } }),
    stream({ type: 'message_stop' }),
    result('Fixed.', { duration_api_ms: 900 }),
  )
  await until(() => run.fake.inputClosed, 'the input to close')
  run.fake.exit(0)
  const ended = await run.finished
  assert.equal(ended.status, 'completed')
  const { stages, firstObservedOutputMs, dispatchElapsedMs, ...facts } = ended.performance!
  // The responses one by one are in the event only.
  assert.equal('steps' in ended.performance!, false)
  const [{ steps }] = loggedEvents(root) as unknown as [{ steps: Record<'at' | 'first' | 'text' | 'end' | 'input' | 'cacheRead' | 'output', number | null>[] }]

  assert.deepEqual(facts, {
    schemaVersion: 1,
    runId: RUN_ID,
    sessionId: RUN_ID,
    responses: 1,
    incomplete: false,
    input: { value: 12, state: 'complete' },
    output: { value: 8, state: 'complete' },
    cacheRead: { value: 0, state: 'complete' },
    cacheWrite: { value: 0, state: 'complete' },
    estimatedUsd: { value: 0.01, state: 'complete' },
    responseDurationMs: { value: 900, state: 'complete' },
    kind: 'main',
    engine: 'claude',
    model: MODEL,
    effort: 'low',
    origin: 'window',
  })
  // Each moment is ms since the turn began, in the order a turn goes.
  const order = ['host', 'admitted', 'spawned', 'prompted', 'ready', 'requested', 'text', 'ended'] as const
  assert.deepEqual(Object.keys(stages).sort(), [...order].sort())
  assert.deepEqual([stages.host, stages.admitted], [10, 40])
  const times = order.map((stage) => stages[stage]!)
  assert.deepEqual(times, [...times].sort((a, b) => a - b))
  assert.ok(stages.spawned! >= 50, 'the turn began before the harness did')
  assert.ok(firstObservedOutputMs !== null && dispatchElapsedMs !== null && firstObservedOutputMs <= dispatchElapsedMs)
  assert.deepEqual(steps.map(({ input, cacheRead, output }) => [input, cacheRead, output]), [[12, 0, 8]])
  assert.ok(steps.every((step) => [step.at, step.first, step.text, step.end].every((at) => typeof at === 'number' && at >= 0)))

  assert.deepEqual(loggedEvents(root), [{ type: 'run_performance', ...ended.performance, steps }])
  const folder = join(root, 'runtime', 'events')
  assert.doesNotMatch(readFileSync(join(folder, readdirSync(folder)[0]!), 'utf8'), /Fixed|flaky/, 'nothing the model or the user wrote')
})

test('a stopped turn still records what it measured, and a log that cannot be written fails nothing', async (t) => {
  const root = temporaryDirectory(t)
  const stop = new AbortController()
  const stopped = launch(t, { request: { signal: stop.signal }, options: { metricsRoot: root } })
  await until(() => stopped.send(), 'the run to start')
  stopped.fake.print(init())
  await until(() => statSync(stopped.request.sessionFile, { throwIfNoEntry: false }), 'the session to begin')
  stop.abort()
  const ended = await stopped.finished
  assert.equal(ended.status, 'interrupted')
  assert.deepEqual([ended.performance?.incomplete, ended.performance?.origin, ended.performance?.kind, ended.performance?.responses], [true, 'run', 'work', 0])
  assert.deepEqual(Object.keys(ended.performance!.stages), ['spawned', 'prompted', 'ready', 'ended'])
  assert.deepEqual(loggedEvents(root), [{ type: 'run_performance', ...ended.performance, steps: [] }])

  // A data root that is a file takes no event, and the turn goes on as ever.
  const blocked = join(temporaryDirectory(t), 'a-file')
  writeFileSync(blocked, '')
  const run = launch(t, { options: { metricsRoot: blocked } })
  await until(() => run.send(), 'the run to start')
  run.fake.print(init(), result('Done.'))
  await until(() => run.fake.inputClosed, 'the input to close')
  run.fake.exit(0)
  const done = await run.finished
  assert.equal(done.status, 'completed')
  assert.equal(done.performance?.runId, RUN_ID)
})

// 079-claude-code-commands: /model and /effort reach a turn in flight through Claude Code's control channel.
test("a turn in flight takes a model and a level through Claude Code's control channel", async (t) => {
  const bindings: unknown[] = []
  const run = launch(t, { setup: { onBinding: (model, effort) => bindings.push([model, effort]) } })
  await until(() => run.child(), 'the process handle')
  run.fake.print(init())
  const asked = (subtype: string) => run.fake.written.filter((line) => line.type === 'control_request' && line.request?.subtype === subtype)
  const answer = (line: Line, response: Line) => run.fake.print({ type: 'control_response', response: { request_id: line.request_id, ...response } })

  const change = run.child()!.changeBinding({ model: 'opus', effort: 'high' })
  await until(() => asked('set_model').length === 1, 'the model on stdin')
  assert.deepEqual(asked('set_model')[0]!.request, { subtype: 'set_model', model: 'opus' })
  answer(asked('set_model')[0]!, { subtype: 'success', response: { model: 'claude-opus-5-5' } })
  await until(() => asked('apply_flag_settings').length === 1, 'the level on stdin')
  assert.deepEqual(asked('apply_flag_settings')[0]!.request, { subtype: 'apply_flag_settings', settings: { effortLevel: 'high' } })
  answer(asked('apply_flag_settings')[0]!, { subtype: 'success', response: {} })
  assert.deepEqual(await change, { model: 'claude-code/opus', effort: 'high' })

  assert.deepEqual(bindings.at(-1), ['claude-opus-5-5', 'high'])

  // Claude Code's refusal is the change's failure, in its words, and what it holds stays.
  const refused = run.child()!.changeBinding({ effort: 'max' })
  await until(() => asked('apply_flag_settings').length === 2, 'the second level on stdin')
  answer(asked('apply_flag_settings')[1]!, { subtype: 'error', error: 'Effort is not supported for this model' })
  await assert.rejects(refused, /Effort is not supported for this model/)
  const level = run.child()!.changeBinding({ model: 'sonnet' })
  await until(() => asked('set_model').length === 2, 'the second model on stdin')
  answer(asked('set_model')[1]!, { subtype: 'success', response: {} })
  assert.deepEqual(await level, { model: 'claude-code/sonnet', effort: 'high' })

  assert.deepEqual(bindings.at(-1), [null, 'high'], 'an acknowledged alias without a model id invalidates the old model')

  // Once the turn's result closes Claude's input, nothing more can reach it. One still waiting when Claude exits fails.
  const waiting = run.child()!.changeBinding({ model: 'haiku' })
  await until(() => asked('set_model').length === 3, 'the third model on stdin')
  run.fake.print(result('Done.'))
  await until(() => run.fake.inputClosed, 'the input to close')
  await assert.rejects(run.child()!.changeBinding({ model: 'fable' }), /turn has ended/)
  run.fake.exit(0)
  await assert.rejects(waiting, /turn has ended/)
  assert.equal(asked('set_model').length, 3)
  assert.equal((await run.finished).status, 'completed')
})

test('Claude Code compacts by itself unless its environment or its config turns it off', () => {
  const asked: string[] = []
  const config = (value?: Line) => (path: string) => {
    asked.push(path)
    if (!value) throw Object.assign(Error('No such file.'), { code: 'ENOENT' })
    return JSON.stringify(value)
  }
  assert.equal(autoCompacts({ HOME: '/Users/someone' }, config({ numStartups: 3 })), true)
  assert.equal(autoCompacts({ HOME: '/Users/someone' }, config()), true, 'with no config it compacts by itself')
  assert.equal(autoCompacts({ HOME: '/Users/someone', CLAUDE_CONFIG_DIR: '/claude' }, config({ autoCompactEnabled: false })), false)
  assert.deepEqual(asked, ['/Users/someone/.claude.json', '/Users/someone/.claude.json', '/claude/.claude.json'])
  asked.length = 0
  assert.equal(autoCompacts({ HOME: '/Users/someone', DISABLE_AUTO_COMPACT: '1' }, config({})), false)
  assert.equal(autoCompacts({ HOME: '/Users/someone', DISABLE_COMPACT: 'true' }, config({})), false)
  assert.deepEqual(asked, [], 'a switch in its environment needs no config')
  assert.equal(autoCompacts({ HOME: '/Users/someone', DISABLE_AUTO_COMPACT: '0' }, config({})), true)
})

test('a conferenceTurn resumes the real Claude session with zero tools, no Chrome or MCP, and auto-memory disabled', async (t) => {
  const resumeId = '3e616f5a-5ce5-45f0-94c7-bf17218cd8d3'
  let mcpPrepared = false
  const mcp = { prepare: async () => { mcpPrepared = true; return { servers: {}, release: () => {} } } }
  const run = launch(t, {
    request: { resume: resumeId, conferenceTurn: true, effort: 'max' },
    setup: { chrome: true, mcp: mcp as never, settings: { ...SETTINGS, model: 'opus', effort: 'max' } },
  })
  await until(() => run.send(), 'the conference turn to start')
  assert.equal(mcpPrepared, false)
  const { args, options } = run.spawned[0]!
  const env = options.env as Record<string, string>
  assert.ok(args.includes('--resume'))
  assert.equal(args[args.indexOf('--resume') + 1], resumeId)
  assert.ok(args.includes('--tools'))
  assert.equal(args[args.indexOf('--tools') + 1], '')
  assert.ok(args.includes('--strict-mcp-config'))
  assert.ok(args.includes('--disable-slash-commands'))
  assert.ok(args.includes('--max-turns'))
  assert.equal(args[args.indexOf('--max-turns') + 1], '1')
  assert.equal(args[args.indexOf('--permission-mode') + 1], 'dontAsk')
  assert.equal(args[args.indexOf('--permission-prompts') + 1], 'none')
  assert.equal(args.includes('--chrome'), false)
  assert.equal(args.includes('--mcp-config'), false)
  assert.equal(env.CLAUDE_CODE_DISABLE_AUTO_MEMORY, '1')
  assert.equal(env.CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS, '1')
  run.fake.print(
    init(resumeId),
    { type: 'assistant', message: { id: 'm1', role: 'assistant', model: MODEL, content: [{ type: 'text', text: '{"type":"say","text":"Defending my point"}' }], usage: usage(1, 1) }, parent_tool_use_id: null, session_id: resumeId },
    { type: 'result', subtype: 'success', is_error: false, result: '{"type":"say","text":"Defending my point"}', session_id: resumeId },
  )
  run.fake.exit(0)
  const done = await run.finished
  assert.equal(done.status, 'completed')
  assert.equal(done.text, '{"type":"say","text":"Defending my point"}')
  assert.equal(done.sessionId, resumeId)
})

test('resumed Claude sessions omit --append-system-prompt to preserve Anthropic prompt caching unless resumePromptUnchanged is false or conferenceTurn is true', async (t) => {
  const resumeId = '3e616f5a-5ce5-45f0-94c7-bf17218cd8d3'
  const argsOf = async (request: Partial<ClaudeHarnessRequest>) => {
    const run = launch(t, { request })
    await until(() => run.fake.written.length === 1, 'the prompt')
    run.fake.exit(0)
    await run.finished
    return run.spawned[0]!.args
  }

  // Fresh turn includes --append-system-prompt.
  const fresh = await argsOf({})
  assert.ok(fresh.includes('--append-system-prompt'))

  // Default --resume and explicit resumePromptUnchanged: true omit --append-system-prompt.
  const resumedDefault = await argsOf({ resume: resumeId })
  assert.ok(resumedDefault.includes('--resume'))
  assert.equal(resumedDefault.includes('--append-system-prompt'), false)

  const resumedUnchanged = await argsOf({ resume: resumeId, resumePromptUnchanged: true })
  assert.equal(resumedUnchanged.includes('--append-system-prompt'), false)

  // Explicit resumePromptUnchanged: false and conferenceTurn: true still pass --append-system-prompt.
  const resumedChanged = await argsOf({ resume: resumeId, resumePromptUnchanged: false })
  assert.equal(resumedChanged[resumedChanged.indexOf('--append-system-prompt') + 1], DIRECTIONS)

  const resumedConference = await argsOf({ resume: resumeId, conferenceTurn: true })
  assert.equal(resumedConference[resumedConference.indexOf('--append-system-prompt') + 1], DIRECTIONS)
})
