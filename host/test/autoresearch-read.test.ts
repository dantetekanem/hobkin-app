import assert from 'node:assert/strict'
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { autoresearchHandlers, readAutoresearch } from '../src/autoresearch.ts'
import { Unavailable } from '../src/commands.ts'
import { temporaryDirectory } from './support.ts'

// What pi-autoresearch writes: its files under `.auto/` in the folder it works in, and in the conversation a custom
// entry each time the loop turns on, pauses or stops (`recordAutoresearchActivation`).
const config = { type: 'config', name: 'Faster sort', metricName: 'total_ms', metricUnit: 'ms', bestDirection: 'lower' }
const run = { run: 1, commit: 'a1b2c3d', metric: 40.7, metrics: {}, status: 'keep', description: 'baseline', confidence: null }
const activation = (workDir: string, active: boolean, paused = false) =>
  `${JSON.stringify({ type: 'custom', customType: 'pi-autoresearch.activation', data: { version: 1, workDir, active, paused }, id: 'e1', parentId: null, timestamp: '2026-11-28T10:00:00.000Z' })}\n`
const message = `${JSON.stringify({ type: 'message', id: 'm', message: { role: 'assistant', content: [{ type: 'text', text: 'pi-autoresearch.activation is mentioned in words' }] } })}\n`

function folders(t: Parameters<typeof temporaryDirectory>[0]) {
  const home = temporaryDirectory(t)
  const project = join(home, 'code', 'sort')
  mkdirSync(join(project, '.auto'), { recursive: true })
  const conversation = join(home, 'conversation.jsonl')
  writeFileSync(conversation, message)
  return { home, project, conversation }
}

test('a folder with a session is read as pi-autoresearch reads it, on until it records otherwise', async (t) => {
  const { home, project, conversation } = folders(t)
  writeFileSync(join(project, '.auto', 'log.jsonl'), `${JSON.stringify(config)}\n${JSON.stringify(run)}\n`)
  writeFileSync(join(project, '.auto', 'prompt.md'), '# Faster sort\n')

  const view = await readAutoresearch(project, conversation, { home })
  assert.deepEqual([view?.workDir, view?.phase, view?.playbook, view?.problem, view?.log?.name, view?.log?.runs.length], ['~/code/sort', 'on', true, null, 'Faster sort', 1])

  // What it records later decides, the last word each time: paused, on again, then off.
  appendFileSync(conversation, activation(project, false, true))
  assert.equal((await readAutoresearch(project, conversation, { home }))?.phase, 'paused')
  appendFileSync(conversation, message + activation(project, true))
  assert.equal((await readAutoresearch(project, conversation, { home }))?.phase, 'on')
  appendFileSync(conversation, activation(project, false))
  assert.equal((await readAutoresearch(project, conversation, { home }))?.phase, 'off')
  // A record about another folder says nothing about this one.
  appendFileSync(conversation, activation(join(home, 'elsewhere'), true))
  assert.equal((await readAutoresearch(project, conversation, { home }))?.phase, 'off')
})

test('a playbook alone is a session waiting for its first run, and a folder without one has none', async (t) => {
  const { home, project, conversation } = folders(t)
  assert.equal(await readAutoresearch(project, conversation, { home }), null)
  writeFileSync(join(project, '.auto', 'prompt.md'), '# Faster sort\n')
  const view = await readAutoresearch(project, conversation, { home })
  assert.deepEqual([view?.phase, view?.playbook, view?.log], ['on', true, null])
  // A conversation that is not there yet records nothing.
  assert.equal((await readAutoresearch(project, join(home, 'missing.jsonl'), { home }))?.phase, 'on')
})

test("workingDir sends the session to another folder, off until this conversation turns it on, and the legacy files still read", async (t) => {
  const { home, project, conversation } = folders(t)
  const elsewhere = join(home, 'bench')
  mkdirSync(join(elsewhere, '.auto'), { recursive: true })
  writeFileSync(join(project, '.auto', 'config.json'), JSON.stringify({ workingDir: '../../bench', maxIterations: 30 }))
  writeFileSync(join(elsewhere, '.auto', 'log.jsonl'), `${JSON.stringify(config)}\n${JSON.stringify(run)}\n`)
  const redirected = await readAutoresearch(project, conversation, { home })
  assert.deepEqual([redirected?.workDir, redirected?.phase, redirected?.log?.runs.length], ['~/bench', 'off', 1])
  appendFileSync(conversation, activation(elsewhere, true))
  assert.equal((await readAutoresearch(project, conversation, { home }))?.phase, 'on')

  // Before `.auto/`, pi-autoresearch kept flat files beside the code.
  const legacy = join(home, 'legacy')
  mkdirSync(legacy)
  writeFileSync(join(legacy, 'autoresearch.jsonl'), `${JSON.stringify(config)}\n${JSON.stringify(run)}\n`)
  assert.equal((await readAutoresearch(legacy, conversation, { home }))?.log?.runs.length, 1)

  const missing = join(home, 'missing-bench')
  writeFileSync(join(project, '.auto', 'config.json'), JSON.stringify({ workingDir: missing }))
  const broken = await readAutoresearch(project, conversation, { home })
  assert.equal(broken?.problem, 'workingDir ~/missing-bench (from .auto/config.json) does not exist.')
})

test("autoresearch.read reads the session in the hobkin's own folder and conversation, and none for a hobkin on Claude Code", async (t) => {
  const { home, project } = folders(t)
  const data = join(home, 'data')
  mkdirSync(join(data, 'hobkins'), { recursive: true })
  writeFileSync(join(project, '.auto', 'log.jsonl'), `${JSON.stringify(config)}\n${JSON.stringify(run)}\n`)
  writeFileSync(join(data, 'hobkins', 'a1b2c3d4.jsonl'), activation(project, false, true))
  let engine: { kind: string } = { kind: 'tier', tier: 'high' } as never
  let projectSessionTurn: number | undefined, machine: object | undefined
  let cwd = project, mode: string | undefined
  const read = async (id: string) => {
    if (id !== 'a1b2c3d4') throw new Error('There is no hobkin with that id.')
    return { hobkin: { id, cwd, mode, engine, projectSessionTurn, machine }, turns: [] }
  }
  const handlers = autoresearchHandlers({ app: () => ({ hobkins: { read } as never }), data: () => data, home })

  const view = await handlers['autoresearch.read']!({ id: 'a1b2c3d4' })
  assert.deepEqual([view?.workDir, view?.phase, view?.log?.runs.length], ['~/code/sort', 'paused', 1])
  await assert.rejects(Promise.resolve(handlers['autoresearch.read']!({ id: 'ffffffff' })), (error: Error) => error instanceof Unavailable && error.message === 'There is no hobkin with that id.')
  projectSessionTurn = 2
  writeFileSync(join(data, 'hobkins', 'a1b2c3d4-2.jsonl'), activation(project, true))
  assert.equal((await handlers['autoresearch.read']!({ id: 'a1b2c3d4' }))?.phase, 'on', 'the project session supersedes the Home session')
  cwd = home; mode = 'autoresearch'; projectSessionTurn = undefined
  assert.deepEqual(await handlers['autoresearch.read']!({ id: 'a1b2c3d4' }), { workDir: '~', phase: 'off', homeDiscussion: true, playbook: false, log: null, problem: null })
  machine = { name: 'worker' }
  assert.equal(await handlers['autoresearch.read']!({ id: 'a1b2c3d4' }), null, 'a worker does not run a Mac project loop')
  machine = undefined
  engine = { kind: 'claude' }
  assert.equal(await handlers['autoresearch.read']!({ id: 'a1b2c3d4' }), null)
})

test('a record still being written when the conversation is read is read whole once it is, even split inside a character', async (t) => {
  const home = temporaryDirectory(t)
  // A folder whose name holds a character of two bytes, so the record can be cut between them.
  const project = join(home, 'sörting')
  mkdirSync(join(project, '.auto'), { recursive: true })
  writeFileSync(join(project, '.auto', 'prompt.md'), '# Faster sort\n')
  const conversation = join(home, 'conversation.jsonl')
  const record = Buffer.from(activation(project, false, true))
  const cut = record.indexOf(Buffer.from('ö')) + 1

  writeFileSync(conversation, record.subarray(0, cut))
  assert.equal((await readAutoresearch(project, conversation, { home }))?.phase, 'on', 'half a record says nothing yet')

  appendFileSync(conversation, record.subarray(cut))
  assert.equal((await readAutoresearch(project, conversation, { home }))?.phase, 'paused')
})
