import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { projectSuggestion } from '#shared/protocol/hobkin-project.ts'
import { hobkinHandlers } from '../src/hobkins.ts'
import { runCommand } from '../src/commands.ts'
import { temporaryDirectory } from './support.ts'

const reply = 'Move to the project?\n```hobkin-project\n{"project":"app","task":"Inspect the tests."}\n```'

test('a single terminal project fence carries only bounded project data', () => {
  assert.deepEqual(projectSuggestion(reply), { project: 'app', task: 'Inspect the tests.' })
  for (const malformed of [reply + '\nmore words', reply + '\n' + reply, reply.replace('app', '../app'), reply.replace('"task":', '"cwd":"/tmp","task":'), reply.replace('Inspect the tests.', ' '), reply.replace('Inspect the tests.', 'x'.repeat(8193)), reply.replace('Inspect the tests.', '/settings'), reply.replace('Inspect the tests.', 'a\\u202eb')]) assert.equal(projectSuggestion(malformed), null)
})

test('the window must approve the exact current user-origin offer before native continuation', async t => {
  const base = realpathSync(temporaryDirectory(t)), root = join(base, 'state'), cwd = join(base, 'app')
  mkdirSync(root); mkdirSync(cwd)
  const git = (...args: string[]) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  git('init'); git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '--allow-empty', '-m', 'first')
  mkdirSync(join(root, 'work'))
  writeFileSync(join(root, 'work', 'projects.jsonl'), JSON.stringify({ slug: 'app', state: 'chosen', path: cwd }) + '\n')
  const id = 'a1b2c3d4', fromRun = 'run-1', called: unknown[] = []
  const turn = { n: 1, run: fromRun, reply, from: { kind: 'user' }, status: 'completed' }
  const chat = { state: 'waiting', run: null, cwd: base, turns: 1, mode: undefined as string | undefined }
  const runtime = { read: async () => ({ hobkin: chat, turns: [turn] }), continueInProject: async (...args: unknown[]) => { called.push(args); return { id, run: 'next' } } }
  let dropDuringSetup = false
  const handlers = hobkinHandlers({ app: () => ({ hobkins: runtime as never }), data: () => root, home: base, claudeMissing: async () => null, modelProblem: () => null,
    autoresearchMissing: async () => {
      if (dropDuringSetup) writeFileSync(join(root, 'work', 'projects.jsonl'), JSON.stringify({ slug: 'app', state: 'dropped', path: cwd }) + '\n')
      return null
    },
  })
  const shown = await handlers['hobkin.projectOffer']!({ id, fromRun })
  assert.deepEqual(shown, { project: 'app', cwd, revision: git('rev-parse', 'HEAD'), task: 'Inspect the tests.' })
  const approval = { id, fromRun, ...shown }
  const hooks = { from: 'window' as const, before: async () => { throw Error('private command must not reach hooks') }, after: () => { throw Error('private outcome must not reach hooks') } }
  assert.equal((await runCommand(handlers, 'hobkin.projectOffer', { id, fromRun })).ok, false)
  assert.equal((await runCommand(handlers, 'hobkin.projectContinue', approval)).ok, false)
  assert.equal((await runCommand(handlers, 'hobkin.projectContinue', { ...approval, cwd: base }, hooks)).ok, false)
  assert.equal((await runCommand(handlers, 'hobkin.projectContinue', { ...approval, task: 'Not the task in the window.' }, hooks)).ok, false)
  assert.equal((await runCommand(handlers, 'hobkin.projectContinue', approval, { ...hooks, from: 'hobkin' })).ok, false)
  assert.equal(called.length, 0)
  assert.equal((await runCommand(handlers, 'hobkin.projectContinue', approval, hooks)).ok, true)
  assert.deepEqual(called, [[id, { fromRun, cwd, revision: shown.revision, task: shown.task }]])
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '--allow-empty', '-m', 'second')
  assert.equal((await runCommand(handlers, 'hobkin.projectContinue', approval, hooks)).ok, false)
  turn.from.kind = 'main'
  assert.equal((await runCommand(handlers, 'hobkin.projectOffer', { id, fromRun }, hooks)).ok, false)

  turn.from.kind = 'user'
  chat.mode = 'autoresearch'
  const experiment = await handlers['hobkin.projectOffer']!({ id, fromRun })
  assert.equal(experiment.autoresearch, true)
  dropDuringSetup = true
  assert.equal((await runCommand(handlers, 'hobkin.projectContinue', { ...approval, revision: experiment.revision }, hooks)).ok, false)
  assert.equal(called.length, 1)
})

test('a native window can explicitly approve a local Home experiment without a suggestion', async t => {
  const base = realpathSync(temporaryDirectory(t)), root = join(base, 'state'), cwd = join(base, 'app')
  mkdirSync(root); mkdirSync(cwd)
  const git = (...args: string[]) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  git('init'); git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '--allow-empty', '-m', 'first')
  mkdirSync(join(root, 'work'))
  const projects = join(root, 'work', 'projects.jsonl')
  writeFileSync(projects, JSON.stringify({ slug: 'app', state: 'chosen', path: cwd }) + '\n')
  const id = 'a1b2c3d4', fromRun = 'run-1', calls: unknown[] = []
  const turn = { n: 1, run: fromRun, asked: 'Discuss the goal.', reply: 'A plain response.', from: { kind: 'user' }, status: 'completed' }
  const chat = { state: 'waiting', run: null, cwd: base, turns: 1, mode: 'autoresearch', machine: undefined as unknown, subagentMachine: undefined as unknown }
  const runtime = { read: async () => ({ hobkin: chat, turns: [turn] }), continueInProject: async (...args: unknown[]) => { calls.push(args); return { id, run: 'next' } } }
  let missing: string | null = null
  let dropDuringSetup = false
  const handlers = hobkinHandlers({ app: () => ({ hobkins: runtime as never }), data: () => root, home: base, claudeMissing: async () => null, modelProblem: () => null, autoresearchMissing: async () => {
    if (dropDuringSetup) writeFileSync(projects, JSON.stringify({ slug: 'app', state: 'dropped', path: cwd }) + '\n')
    return missing
  } })
  const hooks = { from: 'window' as const, before: async () => { throw Error('private command must not reach hooks') }, after: () => { throw Error('private outcome must not reach hooks') } }
  const approval = { id, fromRun, project: 'app', task: 'Compare the existing test timings.' }
  assert.deepEqual(await runCommand(handlers, 'hobkin.startExperiment', approval, hooks), { ok: true, value: { id, run: 'next' } })
  assert.deepEqual(calls, [[id, { fromRun, cwd, revision: git('rev-parse', 'HEAD'), task: approval.task }]])
  assert.equal((await runCommand(handlers, 'hobkin.startExperiment', approval)).ok, false)
  assert.equal((await runCommand(handlers, 'hobkin.startExperiment', approval, { ...hooks, from: 'hobkin' })).ok, false)
  for (const task of [' ', '/settings', 'x'.repeat(8193), 'a\u202eb']) assert.equal((await runCommand(handlers, 'hobkin.startExperiment', { ...approval, task }, hooks)).ok, false)
  for (const extra of [{ cwd }, { testing: true }, { subagentMachine: {} }, { expectedWorker: {} }]) assert.equal((await runCommand(handlers, 'hobkin.startExperiment', { ...approval, ...extra }, hooks)).ok, false)
  assert.equal((await runCommand(handlers, 'hobkin.startExperiment', { ...approval, project: 'unknown' }, hooks)).ok, false)
  assert.equal((await runCommand(handlers, 'hobkin.startExperiment', { ...approval, fromRun: 'old' }, hooks)).ok, false)
  chat.mode = 'chat'
  assert.equal((await runCommand(handlers, 'hobkin.startExperiment', approval, hooks)).ok, false)
  chat.mode = 'autoresearch'; chat.machine = {}
  assert.equal((await runCommand(handlers, 'hobkin.startExperiment', approval, hooks)).ok, false)
  chat.machine = undefined; chat.subagentMachine = {}
  assert.equal((await runCommand(handlers, 'hobkin.startExperiment', approval, hooks)).ok, false)
  chat.subagentMachine = undefined; turn.from.kind = 'main'
  assert.equal((await runCommand(handlers, 'hobkin.startExperiment', approval, hooks)).ok, false)
  turn.from.kind = 'user'; missing = 'Missing extension'
  assert.equal((await runCommand(handlers, 'hobkin.startExperiment', approval, hooks)).ok, false)
  missing = null; chat.cwd = cwd
  assert.equal((await runCommand(handlers, 'hobkin.startExperiment', approval, hooks)).ok, false)
  chat.cwd = base; dropDuringSetup = true
  assert.equal((await runCommand(handlers, 'hobkin.startExperiment', approval, hooks)).ok, false)
  assert.equal(calls.length, 1)
})
