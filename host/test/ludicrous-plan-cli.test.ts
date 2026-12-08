import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { atomicJson, initialize } from 'hobkin/src/cli/config.mjs'
import { chooseProject, setProjectPaused } from 'hobkin/src/cli/work/store.mjs'
import { afterTest, Client, hostFor, temporaryDirectory } from './support.ts'

const entry = fileURLToPath(new URL('../../packages/hobkin/src/cli/main.mjs', import.meta.url))
const plan = {
  areas: [
    { id: 'foundation', name: 'Foundation', depends: [], summary: 'Shared contracts', checks: ['not-a-real-build-command'] },
    { id: 'api', name: 'API', depends: ['foundation'] },
  ],
  questions: [
    { id: 'storage', question: 'Where do the tide tables live?', options: [{ id: 'local', label: 'On disk' }, { id: 'cloud', label: 'In the cloud' }], pick: 'cloud', why: 'Shared access' },
    { id: 'clock', question: 'Which time zone?', options: [{ id: 'utc', label: 'UTC' }, { id: 'port', label: 'Port local time' }], pick: 'utc' },
  ],
}
const projectedPlan = {
  areas: [
    { id: 'foundation', name: 'Foundation', depends: [], summary: 'Shared contracts' },
    { id: 'api', name: 'API', depends: ['foundation'], summary: null },
  ],
  questions: [plan.questions[0], { ...plan.questions[1], why: null }],
}

test('real CLI reads only the exact Ludicrous run and plan published by a running scripted host', async t => {
  const directory = temporaryDirectory(t)
  const home = join(directory, 'home')
  const folder = join(directory, 'harbor')
  const planPath = join(folder, '_specs', 'ludicrous', 'plan.json')
  const current = join(home, 'ludicrous', 'current.json')
  const projects = join(home, 'work', 'projects.jsonl')
  mkdirSync(folder)
  initialize(home, { cwd: directory })
  const { slug } = chooseProject(home, folder, 'important')
  setProjectPaused(home, slug, true)

  const first = 'fixture-run-one'
  const second = 'fixture-run-two'
  const runPath = (id: string) => join(home, 'ludicrous', id, 'run.json')
  // Seed a disposable selected project and saved records. No planner, build, worker, Go or Git operation runs.
  const publishFixture = (id: string) => {
    atomicJson(runPath(id), {
      id, slug, name: 'Harbor', folder, remote: null, base: 'main', branch: 'ludicrous/harbor',
      idea: 'Fixture-only harbor idea', tier: 30, phase: 'plan-ready', step: null, round: null,
      planned: true, approved: false, answers: {}, startedAt: '2026-11-27T12:00:00.000Z',
      buildingSince: null, builtMs: 0, waitingUntil: null, stoppedAt: null, doneAt: null,
      spawned: 0, tokens: 0, pr: null, lines: [],
    })
    atomicJson(current, { run: id })
  }
  publishFixture(first)
  atomicJson(planPath, plan)
  const run = (id: string, json = true) => new Promise<{ code: number; stdout: string; stderr: string }>(resolve => {
    execFile(process.execPath, [entry, 'ludicrous', 'plan', 'show', id, ...(json ? ['--json'] : []), '--home', home], { cwd: directory, timeout: 15_000, env: { ...process.env, HOBKIN_HOME: home } }, (error, stdout, stderr) => resolve({ code: error ? 1 : 0, stdout, stderr }))
  })
  // Even with the exact saved run and readable plan in its Work folder, the offline CLI must not fall back to either.
  const offline = await run(first)
  assert.notEqual(offline.code, 0, offline.stdout)
  assert.equal(offline.stdout, '')
  assert.ok(!offline.stderr.includes('Where do the tide tables live?'))

  let modelCalls = 0
  const host = await hostFor(t, { root: home, integrationFolder: [], keychain: false, scripted: { reply: () => { modelCalls++; return { text: 'Unexpected model call' } } } })
  const client = await Client.connect(host)
  afterTest(t, () => client.close())
  await client.live()
  const latest = () => client.received.flatMap(message => message.type === 'state' && message.ludicrous ? [message.ludicrous] : []).at(-1)
  const published = (id: string | null) => client.until(() => (latest()?.run?.id ?? null) === id && latest() !== undefined, `published Ludicrous run ${id}`)
  await published(first)
  assert.deepEqual(latest()?.run?.plan, projectedPlan)

  const show = async (id: string, expectedPlan: typeof projectedPlan | { areas: typeof projectedPlan.areas; questions: [] }) => {
    const result = await run(id)
    assert.equal(result.code, 0, result.stderr)
    assert.deepEqual(JSON.parse(result.stdout), {
      source: 'live-published-plan', liveVerified: true, approvalVerified: false,
      run: { id, slug, name: 'Harbor', phase: 'plan-ready', planned: true, tier: 30, plan: expectedPlan },
    })
    for (const privateText of [host.token, home, folder, 'Fixture-only harbor idea', 'not-a-real-build-command']) assert.ok(!result.stdout.includes(privateText))
  }
  const refused = async (id: string) => {
    const result = await run(id)
    assert.notEqual(result.code, 0, result.stdout)
    assert.equal(result.stdout, '')
    assert.ok(result.stderr.trim())
    for (const privateText of [host.token, home, folder, 'Where do the tide tables live?', 'Port local time']) assert.ok(!result.stderr.includes(privateText))
  }
  const capture = () => {
    const files = [projects, current, runPath(first), runPath(second), planPath]
    return { files: files.map(path => existsSync(path) ? readFileSync(path) : null), runFiles: readdirSync(join(home, 'ludicrous'), { recursive: true }).sort(), projectFiles: readdirSync(folder, { recursive: true }).sort(), modelCalls }
  }
  let before = capture()
  await show(first, projectedPlan)
  const text = await run(first, false)
  assert.equal(text.code, 0, text.stderr)
  assert.match(text.stdout, /Planner recommendations\/defaults only; approval not verified\./)
  for (const question of projectedPlan.questions) {
    assert.ok(text.stdout.includes(question.question))
    for (const option of question.options) assert.ok(text.stdout.includes(option.label))
  }
  assert.match(text.stdout, /In the cloud.*planner recommendation/i)
  assert.match(text.stdout, /UTC.*planner recommendation/i)
  await refused('fixture-nonexistent-run')
  assert.deepEqual(capture(), before, 'inspection never changes the project, run, plan or starts any agent')
  assert.equal(latest()?.run?.spawned, 0)
  assert.equal(latest()?.run?.running, 0)

  // The plan lives in the work folder, not the home. Empty questions in a readable plan are distinct from a missing plan.
  atomicJson(planPath, { ...plan, questions: [] })
  publishFixture(second)
  await published(second)
  const emptyPlan = { ...projectedPlan, questions: [] as [] }
  assert.deepEqual(latest()?.run?.plan, emptyPlan)
  before = capture()
  await refused(first) // The old run record remains saved; a replacement may not masquerade as the requested run.
  await show(second, emptyPlan)
  assert.deepEqual(capture(), before)

  rmSync(planPath)
  await client.until(() => latest()?.run?.id === second && latest()?.run?.plan === null, 'the missing plan')
  before = capture()
  await refused(second)
  assert.deepEqual(capture(), before)

  rmSync(current)
  await published(null)
  before = capture()
  await refused(second)
  assert.deepEqual(capture(), before)
  assert.equal(modelCalls, 0)
})
