import assert from 'node:assert/strict'
import type { spawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { PassThrough, Writable } from 'node:stream'
import { test } from 'node:test'
import { ClaudeCommands } from '../src/claude-code/commands.ts'

const SESSION = '5d1c8e0a-7b2f-4c3d-9e4a-6f5b8a7c9d01'

type Line = Record<string, any>

/** A `claude -p` on stream-json that answers each line it is sent with `answer`'s records, and ends when its input closes. */
class FakeClaude extends EventEmitter {
  pid = 4242
  readonly stdout = new PassThrough()
  readonly stderr = new PassThrough()
  readonly stdin: Writable
  readonly written: Line[] = []
  signals: string[] = []

  constructor(answer: (line: Line) => Line[]) {
    super()
    let pending = ''
    this.stdin = new Writable({
      write: (chunk, _encoding, done) => {
        pending += String(chunk)
        for (let end = pending.indexOf('\n'); end !== -1; end = pending.indexOf('\n')) {
          const line = JSON.parse(pending.slice(0, end)) as Line
          pending = pending.slice(end + 1)
          this.written.push(line)
          for (const record of answer(line)) this.stdout.write(`${JSON.stringify(record)}\n`)
        }
        done()
      },
      final: (done) => {
        done()
        this.end(0, null)
      },
    })
  }

  end(code: number | null, signal: string | null) {
    this.stdout.end()
    this.stderr.end()
    this.emit('exit', code, signal)
    setImmediate(() => this.emit('close', code, signal))
  }

  kill(signal: string) {
    this.signals.push(signal)
    this.end(null, signal)
    return true
  }
}

// What Claude Code's `initialize` lists: skills, prompt commands, its local ones, and the ones hobkin leaves out.
const LISTED = [
  { name: 'humanizer', description: 'Rewrite AI-sounding text\nso it reads naturally (user)', argumentHint: '' },
  { name: 'code-review', description: 'Review the current diff', argumentHint: '[low|medium|high]' },
  { name: 'compact', description: 'Free up context by summarizing the conversation so far', argumentHint: '<optional custom summarization instructions>' },
  { name: 'usage', description: 'Show session cost, plan usage, and what is contributing to your limits', argumentHint: '' },
  { name: 'context', description: 'Show current context usage', argumentHint: '' },
  { name: 'recap', description: 'Generate a one-line session recap now', argumentHint: '' },
  ...['model', 'effort', 'clear', 'rename', 'color', 'focus', 'doctor', 'heapdump', 'reload-plugins', 'ultrareview', 'usage-credits', 'extra-usage', 'fast', 'workflow-launch-exec', '__remote-workflow'].map((name) => ({
    name,
    description: `The ${name} command`,
    argumentHint: '',
  })),
]

/** Each process the commands start, with how it was started, answering `initialize` and each message as `answers` says. */
function fixture(answers: { initialize?: (line: Line) => Line[]; message?: (line: Line) => Line[] } = {}) {
  const started: { command: string; args: string[]; cwd: string; claude: FakeClaude }[] = []
  const listing = (line: Line) => [{ type: 'control_response', response: { subtype: 'success', request_id: line.request_id, response: { commands: LISTED, models: [] } } }]
  const answer = (line: Line): Line[] => {
    if (line.type === 'control_request' && line.request?.subtype === 'initialize') return (answers.initialize ?? listing)(line)
    if (line.type === 'user') return answers.message?.(line) ?? []
    return []
  }
  const spawnProcess = ((command: string, args: string[], options: { cwd: string }) => {
    const claude = new FakeClaude(answer)
    started.push({ command, args, cwd: options.cwd, claude })
    return claude
  }) as unknown as typeof spawn
  let clock = 1_000_000
  const commands = new ClaudeCommands({
    findClaude: () => '/opt/claude/bin/claude',
    spawnProcess,
    env: { PATH: '/usr/bin:/bin' },
    now: () => clock,
    answerMs: 200,
  })
  return { commands, started, later: (ms: number) => (clock += ms) }
}

const textOf = (line: Line) => line.message?.content?.[0]?.text
const local = (command: string, text: string, more: Line = {}) => [
  { type: 'assistant', message: { model: '<synthetic>', role: 'assistant', content: [{ type: 'text', text }] }, parent_tool_use_id: null, session_id: SESSION },
  { type: 'result', subtype: 'success', is_error: false, result: text, local_command: command, session_id: SESSION, total_cost_usd: 0, ...more },
]

test("Claude Code's commands are read from its initialize answer, without the left-out ones, and kept for the folder", async () => {
  const { commands, started, later } = fixture()

  const listed = await commands.list('/work')
  assert.deepEqual(listed, [
    { name: 'humanizer', description: 'Rewrite AI-sounding text\nso it reads naturally (user)', argumentHint: '', way: 'sent' },
    { name: 'code-review', description: 'Review the current diff', argumentHint: '[low|medium|high]', way: 'sent' },
    { name: 'compact', description: 'Free up context by summarizing the conversation so far', argumentHint: '<optional custom summarization instructions>', way: 'sent' },
    { name: 'usage', description: 'Show session cost, plan usage, and what is contributing to your limits', argumentHint: '', way: 'shown' },
    { name: 'context', description: 'Show current context usage', argumentHint: '', way: 'shown' },
    { name: 'recap', description: 'Generate a one-line session recap now', argumentHint: '', way: 'shown' },
  ])

  // One short process in the folder, which saves no session, loads no MCP server, and sends no message: no model runs.
  assert.equal(started.length, 1)
  const [ask] = started
  assert.equal(ask!.cwd, '/work')
  for (const flag of ['-p', '--no-session-persistence', '--strict-mcp-config', '--verbose']) assert.ok(ask!.args.includes(flag), flag)
  assert.equal(ask!.args[ask!.args.indexOf('--input-format') + 1], 'stream-json')
  assert.equal(ask!.args[ask!.args.indexOf('--output-format') + 1], 'stream-json')
  assert.deepEqual(ask!.claude.written.map((line) => [line.type, line.request?.subtype]), [['control_request', 'initialize']])

  // Kept for the folder for ten minutes, asked once by callers at the same time, and asked again after.
  await Promise.all([commands.list('/work'), commands.list('/work')])
  later(9 * 60_000)
  await commands.list('/work')
  assert.equal(started.length, 1)
  await commands.list('/other')
  assert.equal(started.length, 2, 'another folder has its own')
  later(2 * 60_000)
  await commands.list('/work')
  assert.equal(started.length, 3)
})

test('a list Claude Code could not give is not kept, so the next ask tries again', async () => {
  let refuse = true
  const { commands, started } = fixture({
    initialize: (line) =>
      refuse
        ? [{ type: 'control_response', response: { subtype: 'error', request_id: line.request_id, error: 'Not signed in' } }]
        : [{ type: 'control_response', response: { subtype: 'success', request_id: line.request_id, response: { commands: LISTED.slice(0, 1) } } }],
  })

  await assert.rejects(commands.list('/work'), /Not signed in/)
  refuse = false
  assert.deepEqual((await commands.list('/work')).map(({ name }) => name), ['humanizer'])
  assert.equal(started.length, 2)

  // A Claude that never answers is ended after the wait, and one that is not installed is not started.
  const silent = fixture({ initialize: () => [] })
  await assert.rejects(silent.commands.list('/work'), /did not answer/)
  assert.deepEqual(silent.started[0]!.claude.signals, ['SIGTERM'])
  const none = new ClaudeCommands({ findClaude: () => null })
  await assert.rejects(none.list('/work'), /not installed/)
})

test('an info command runs in a process of its own that resumes the session without saving to it', async () => {
  const { commands, started } = fixture({
    message: (line) => (textOf(line) === '/context' ? local('context', '## Context Usage\n\n| Category | Tokens |\n|---|---|\n| Messages | 1.9k |') : local('usage', 'Current week (all models): 56% used')),
  })

  const shown = await commands.show({ cwd: '/work', session: SESSION, model: 'opus', effort: 'high', name: 'context', args: '' })
  assert.equal(shown, '## Context Usage\n\n| Category | Tokens |\n|---|---|\n| Messages | 1.9k |')
  const [context] = started
  assert.equal(context!.cwd, '/work')
  assert.equal(context!.args[context!.args.indexOf('--resume') + 1], SESSION)
  assert.equal(context!.args[context!.args.indexOf('--model') + 1], 'opus')
  assert.equal(context!.args[context!.args.indexOf('--effort') + 1], 'high')
  assert.ok(context!.args.includes('--no-session-persistence'), 'the session file is read, never written')
  assert.ok(!context!.args.includes('--strict-mcp-config'), "the agent's MCP servers count in its context")
  assert.deepEqual(context!.claude.written.map(textOf), ['/context'])

  // /usage is the account's, so it resumes nothing. Claude Code's own default model and level pass nothing.
  assert.equal(await commands.show({ cwd: '/work', session: SESSION, model: 'default', effort: 'default', name: 'usage', args: '' }), 'Current week (all models): 56% used')
  const usage = started[1]!
  for (const flag of ['--resume', '--model', '--effort']) assert.ok(!usage.args.includes(flag), flag)

  // An agent with no session yet answers from a fresh one. Only an info command runs this way.
  await commands.show({ cwd: '/work', session: null, model: null, effort: null, name: 'context', args: '' })
  assert.ok(!started[2]!.args.includes('--resume'))
  await assert.rejects(commands.show({ cwd: '/work', session: SESSION, model: null, effort: null, name: 'code-review', args: '' }), /not one Claude Code answers by itself/)
  assert.equal(started.length, 3)
})

test("an info command that fails says so in Claude Code's words, and one that never answers is ended", async () => {
  const failing = fixture({ message: () => [{ type: 'result', subtype: 'success', is_error: true, result: 'Usage is only available for subscription plans.', session_id: SESSION }] })
  await assert.rejects(failing.commands.show({ cwd: '/work', session: null, model: null, effort: null, name: 'usage', args: '' }), /only available for subscription plans/)

  const silent = fixture({ message: () => [] })
  await assert.rejects(silent.commands.show({ cwd: '/work', session: null, model: null, effort: null, name: 'usage', args: '' }), /did not answer \/usage/)
  assert.deepEqual(silent.started[0]!.claude.signals, ['SIGTERM'])

  // One that ends before it answers says how it ended.
  const gone = fixture({
    message: () => {
      setImmediate(() => gone.started[0]!.claude.end(1, null))
      return []
    },
  })
  await assert.rejects(gone.commands.show({ cwd: '/work', session: null, model: null, effort: null, name: 'recap', args: '' }), /ended before it answered \/recap/)
})
