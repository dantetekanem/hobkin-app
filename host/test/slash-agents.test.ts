import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import type { RunSummary } from '#shared/protocol/snapshot.ts'
import { SlashCommands } from '../src/slash.ts'
import { temporaryDirectory } from './support.ts'

// What Pi's `get_commands` lists for an agent's session: an extension command, a prompt template and a skill.
const COMMANDS = [
  { name: 'review', description: 'Review the branch\nand say what is left', source: 'extension' },
  { name: 'fix-tests', description: 'Fix failing tests', source: 'prompt' },
  { name: 'skill:humanizer', description: 'Rewrite AI-sounding text', source: 'skill' },
]
const HOBKIN = 'abcd1234'
const RUNS: RunSummary[] = [
  { id: 'run-1', kind: 'background', state: 'running', title: 'Fix the parser', scheduleId: 'job.fix' },
  { id: 'run-2', kind: 'background', state: 'completed', title: 'Old', scheduleId: 'job.old' },
]

/** hobkin's application as far as agents' commands go: it records what reaches each session. */
function fixture(t: TestContext, { hobkinState = 'waiting' } = {}) {
  const calls: unknown[][] = []
  const app = {
    runtime: {
      runCommands: async (run: string) => {
        if (run !== 'run-1') throw Error('That agent is not working.')
        return structuredClone(COMMANDS)
      },
    },
    runner: {
      messageCheck: async (request: { message?: string }) => {
        calls.push(['message', request])
        return { status: request.message?.startsWith('/review') ? 'handled' : 'queued' }
      },
    },
    hobkins: {
      commands: async (id: string) => (id === HOBKIN ? structuredClone(COMMANDS) : Promise.reject(Error('There is no hobkin with that id.'))),
      read: async () => ({ hobkin: { state: hobkinState } }),
      say: async (id: string, args: { text: string }) => {
        calls.push(['say', id, args])
        return { started: hobkinState === 'waiting', queued: false, run: `hobkin:${id}:2` }
      },
    },
  }
  const slash = new SlashCommands({ root: temporaryDirectory(t), clear: async () => {}, runs: () => RUNS })
  return { calls, slash, app: app as never }
}

const names = (listed: { name: string }[]) => listed.map(({ name }) => name)

test("an agent's page lists what Pi offers its own session, by name, and none while no session holds it", async (t) => {
  const { slash, app } = fixture(t)

  const listed = await slash.list(app, { run: 'run-1' })
  assert.deepEqual(listed, [
    { name: '/fix-tests', description: 'Fix failing tests', source: 'pi', count: 0 },
    { name: '/review', description: 'Review the branch', source: 'pi', count: 0 },
    { name: '/skill:humanizer', description: 'Rewrite AI-sounding text', source: 'pi', count: 0 },
  ])
  assert.deepEqual(names(await slash.list(app, { hobkin: HOBKIN })), ['/fix-tests', '/review', '/skill:humanizer'], "hobkin's own commands are the main chat's only")

  assert.deepEqual(await slash.list(app, { run: 'run-2' }), [], 'a finished run has no session to ask')
  assert.deepEqual(await slash.list(app, { hobkin: 'ffffffff' }), [])
  assert.deepEqual(await slash.list({ runtime: {}, hobkins: {} } as never, { run: 'run-1' }), [], 'a runtime from before lists none')
})

test("an agent's command goes to its own session as typed, and is counted with the main chat's", async (t) => {
  const { calls, slash, app } = fixture(t)

  // A template or a skill becomes the message Pi expands. An extension command runs, and nothing is sent as a message.
  assert.deepEqual(await slash.run(app, '/fix-tests', 'the parser', { run: 'run-1' }), { sent: { run: 'run-1', started: false } })
  assert.deepEqual(await slash.run(app, '/review', '', { run: 'run-1' }), { said: 'Ran /review.' })
  assert.deepEqual(calls, [
    ['message', { scheduleId: 'job.fix', runId: 'run-1', message: '/fix-tests the parser' }],
    ['message', { scheduleId: 'job.fix', runId: 'run-1', message: '/review' }],
  ])
  const counted = Object.fromEntries((await slash.list(app, { run: 'run-1' })).map(({ name, count }) => [name, count]))
  assert.deepEqual(counted, { '/fix-tests': 1, '/review': 1, '/skill:humanizer': 0 })

  // What its session does not offer is not sent, and a run that is not working takes nothing.
  await assert.rejects(slash.run(app, '/nope', '', { run: 'run-1' }), /There is no command \/nope/)
  await assert.rejects(slash.run(app, '/fix-tests', '', { run: 'run-2' }), /There is no command/)
  assert.equal(calls.length, 2)
})

test('a durable hobkin takes a template or skill while it waits, and runs an extension command only while it works', async (t) => {
  const waiting = fixture(t)
  assert.deepEqual(await waiting.slash.run(waiting.app, '/skill:humanizer', 'the notes', { hobkin: HOBKIN }), { sent: { run: `hobkin:${HOBKIN}:2`, started: true } })
  await assert.rejects(waiting.slash.run(waiting.app, '/review', '', { hobkin: HOBKIN }), /runs \/review only while it works/)
  assert.deepEqual(waiting.calls, [['say', HOBKIN, { text: '/skill:humanizer the notes' }]])

  const working = fixture(t, { hobkinState: 'working' })
  assert.deepEqual(await working.slash.run(working.app, '/review', 'now', { hobkin: HOBKIN }), { said: 'Ran /review.' })
  assert.deepEqual(working.calls, [['say', HOBKIN, { text: '/review now' }]])
})

// 079-claude-code-commands: an agent on Claude Code lists and runs Claude Code's own commands.
const CLAUDE_HOBKIN = 'c1a2d3e4'
const SESSION = '5d1c8e0a-7b2f-4c3d-9e4a-6f5b8a7c9d01'
const FIRST_TURN = '6e2d9f1b-8c3a-4d4e-af5b-7a6c9b8d0e12'
const RUN_SESSION = '7f3e0a2c-9d4b-4e5f-b06c-8b7d0c9e1f23'
const CLAUDE_LISTED = [
  { name: 'humanizer', description: 'Rewrite AI-sounding text\nso it reads naturally (user)', argumentHint: '', way: 'sent' },
  { name: 'usage', description: 'Show session cost and plan usage', argumentHint: '', way: 'shown' },
  { name: 'context', description: 'Show current context usage', argumentHint: '', way: 'shown' },
] as const

/** hobkin with a durable hobkin on Claude Code, one on Pi and a run the host sent to Claude Code, and Claude Code's commands. */
function claudeFixture(t: TestContext, { hobkinState = 'waiting', engineSession = SESSION as string | null, offers = true } = {}) {
  const calls: unknown[][] = []
  const turn = hobkinState === 'working' ? `hobkin:${CLAUDE_HOBKIN}:3` : null
  const state = {
    hobkins: {
      [CLAUDE_HOBKIN]: { id: CLAUDE_HOBKIN, cwd: '/work', engine: { kind: 'claude', model: 'opus', effort: 'high' }, state: hobkinState, run: turn, ...(engineSession ? { engineSession } : {}) },
      [HOBKIN]: { id: HOBKIN, cwd: '/pi', engine: { kind: 'pi', model: 'test/model', effort: 'medium' }, state: 'waiting', run: null },
    },
    runs: turn ? { [turn]: { id: turn, harnessId: FIRST_TURN } } : {},
  }
  const runs = [...RUNS, { id: 'run-c', kind: 'background', state: 'running', title: 'On Claude', scheduleId: 'job.claude', cwd: '/repo', model: 'claude-code/sonnet', effort: 'medium', harnessId: RUN_SESSION }] as unknown as RunSummary[]
  const app = {
    runtime: { state: async () => structuredClone(state), runCommands: async () => [] },
    runner: {
      messageCheck: async (request: unknown) => {
        calls.push(['message', request])
        return { status: 'queued' }
      },
    },
    hobkins: {
      commands: async () => [],
      read: async () => ({ hobkin: { state: hobkinState } }),
      say: async (id: string, args: { text: string }) => {
        calls.push(['say', id, args])
        return { started: hobkinState === 'waiting', queued: false, run: `hobkin:${id}:4` }
      },
    },
  }
  const claude = {
    list: async (cwd: string) => {
      calls.push(['list', cwd])
      return structuredClone(CLAUDE_LISTED) as never
    },
    show: async (request: { name: string }) => {
      calls.push(['show', request])
      return `Claude Code's answer to /${request.name}`
    },
  }
  const slash = new SlashCommands({
    root: temporaryDirectory(t),
    clear: async () => {},
    runs: () => runs,
    ...(offers ? { claude } : {}),
    onClaudeCode: (run) => run.id === 'run-c',
  })
  return { calls, slash, app: app as never }
}

test("a Claude Code agent's page lists Claude Code's commands for its folder", async (t) => {
  const { calls, slash, app } = claudeFixture(t)
  const rows = [
    { name: '/context', description: 'Show current context usage', source: 'claude', count: 0 },
    { name: '/humanizer', description: 'Rewrite AI-sounding text', source: 'claude', count: 0 },
    { name: '/usage', description: 'Show session cost and plan usage', source: 'claude', count: 0 },
  ]
  assert.deepEqual(await slash.list(app, { hobkin: CLAUDE_HOBKIN }), rows)
  assert.deepEqual(await slash.list(app, { run: 'run-c' }), rows)
  assert.deepEqual(calls, [['list', '/work'], ['list', '/repo']])

  // A hobkin on Pi and a run on Pi list what Pi offers them, and a host that offers none of Claude Code's lists none.
  assert.deepEqual(await slash.list(app, { hobkin: HOBKIN }), [])
  assert.deepEqual(await slash.list(app, { run: 'run-1' }), [])
  const none = claudeFixture(t, { offers: false })
  assert.deepEqual(await none.slash.list(none.app, { hobkin: CLAUDE_HOBKIN }), [])
  assert.equal(calls.length, 2)
})

test('an info command shows Claude Code\'s answer, and a turn starts for none', async (t) => {
  const waiting = claudeFixture(t)
  assert.deepEqual(await waiting.slash.run(waiting.app, '/usage', '', { hobkin: CLAUDE_HOBKIN }), { shown: "Claude Code's answer to /usage" })
  assert.deepEqual(waiting.calls.at(-1), ['show', { cwd: '/work', session: SESSION, model: 'opus', effort: 'high', name: 'usage', args: '' }])
  assert.deepEqual(await waiting.slash.run(waiting.app, '/context', '', { run: 'run-c' }), { shown: "Claude Code's answer to /context" })
  assert.deepEqual(waiting.calls.at(-1), ['show', { cwd: '/repo', session: RUN_SESSION, model: 'sonnet', effort: 'medium', name: 'context', args: '' }])
  assert.ok(!waiting.calls.some(([kind]) => kind === 'say' || kind === 'message'), 'nothing reached an agent')
  const counted = Object.fromEntries((await waiting.slash.list(waiting.app, { hobkin: CLAUDE_HOBKIN })).map(({ name, count }) => [name, count]))
  assert.deepEqual(counted, { '/context': 1, '/humanizer': 0, '/usage': 1 })

  // While its first turn works it has no saved session yet: that turn's own is the one read.
  const working = claudeFixture(t, { hobkinState: 'working', engineSession: null })
  await working.slash.run(working.app, '/context', '', { hobkin: CLAUDE_HOBKIN })
  assert.deepEqual(working.calls.at(-1), ['show', { cwd: '/work', session: FIRST_TURN, model: 'opus', effort: 'high', name: 'context', args: '' }])
})

test('any other Claude Code command goes to the agent as its message', async (t) => {
  const { calls, slash, app } = claudeFixture(t)
  assert.deepEqual(await slash.run(app, '/humanizer', 'the notes', { hobkin: CLAUDE_HOBKIN }), { sent: { run: `hobkin:${CLAUDE_HOBKIN}:4`, started: true } })
  assert.deepEqual(await slash.run(app, '/humanizer', '', { run: 'run-c' }), { sent: { run: 'run-c', started: false } })
  assert.deepEqual(calls.filter(([kind]) => kind !== 'list'), [
    ['say', CLAUDE_HOBKIN, { text: '/humanizer the notes' }],
    ['message', { scheduleId: 'job.claude', runId: 'run-c', message: '/humanizer' }],
  ])
  await assert.rejects(slash.run(app, '/nope', '', { hobkin: CLAUDE_HOBKIN }), /There is no command \/nope/)
})
