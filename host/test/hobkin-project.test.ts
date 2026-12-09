import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, realpathSync, renameSync, writeFileSync } from 'node:fs'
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
  const chat = { id, state: 'waiting', run: null, cwd: base, turns: 1, mode: 'autoresearch', machine: undefined as unknown, subagentMachine: undefined as unknown }
  const runtime = { read: async () => ({ hobkin: chat, turns: [turn] }), continueInProject: async (...args: unknown[]) => { calls.push(args); return { id, run: 'next' } } }
  let missing: string | null = null
  let dropDuringSetup = false
  const handlers = hobkinHandlers({ app: () => ({ hobkins: runtime as never }), data: () => root, home: base, claudeMissing: async () => null, modelProblem: () => null, autoresearchMissing: async () => {
    if (dropDuringSetup) writeFileSync(projects, JSON.stringify({ slug: 'app', state: 'dropped', path: cwd }) + '\n')
    return missing
  } })
  const hooks = { from: 'window' as const, before: async () => { throw Error('private command must not reach hooks') }, after: () => { throw Error('private outcome must not reach hooks') } }
  const approval = { id, fromRun, project: 'app', task: 'Compare the existing test timings.' }
  const prepared = await runCommand(handlers,'hobkin.prepareExperiment',approval,hooks)
  assert.equal(prepared.ok,true); if(!prepared.ok) throw Error('not prepared')
  const { pin } = prepared.value as { pin:string }
  assert.match(pin,/^[a-f0-9]{64}$/); assert.equal(calls.length,0)
  assert.equal((await runCommand(handlers,'hobkin.prepareExperiment',approval)).ok,false)
  assert.deepEqual(await runCommand(handlers, 'hobkin.startExperiment', {...approval,checkoutPin:pin}, hooks), { ok: true, value: { id, run: 'next', cwd } })
  const continuation = (calls[0] as unknown[])[1] as {fromRun:string;cwd:string;revision:string;task:string;experiment:{project:string;pin:string};assertCurrent:()=>void}
  const { assertCurrent, experiment, ...words } = continuation; assertCurrent(); assert.deepEqual(words,{fromRun,cwd,revision:git('rev-parse','HEAD'),task:approval.task});assert.equal(experiment.project,'app');assert.match(experiment.pin,/^[a-f0-9]{64}$/)
  assert.equal((await runCommand(handlers,'hobkin.startExperiment',{...approval,checkoutPin:'0'.repeat(64)},hooks)).ok,false)
  assert.equal((await runCommand(handlers,'hobkin.prepareExperiment',{...approval,worktree:join(base,'absent')},hooks)).ok,false)
  turn.reply='A new reply at the same run.'
  assert.equal((await runCommand(handlers,'hobkin.startExperiment',{...approval,checkoutPin:pin},hooks)).ok,false)
  turn.reply='A plain response.'
  const head = git('rev-parse','HEAD'), originalBranch=git('symbolic-ref','--short','HEAD'); git('switch','-c','different')
  assert.equal(git('rev-parse','HEAD'),head)
  assert.equal((await runCommand(handlers,'hobkin.startExperiment',{...approval,checkoutPin:pin},hooks)).ok,false)
  git('switch',originalBranch)
  // A new checkout at the same absolute name and HEAD is not the previously displayed folder.
  const old = join(base,'previous'); renameSync(cwd,old)
  execFileSync('git',['clone','--quiet','--local',old,cwd],{stdio:'ignore'})
  assert.equal(git('rev-parse','HEAD'),head)
  assert.equal((await runCommand(handlers,'hobkin.startExperiment',{...approval,checkoutPin:pin},hooks)).ok,false)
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
