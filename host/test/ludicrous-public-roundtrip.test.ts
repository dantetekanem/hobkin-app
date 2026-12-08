import assert from 'node:assert/strict'
import { execFile, execFileSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { atomicJson, initialize } from 'hobkin/src/cli/config.mjs'
import { chooseProject } from 'hobkin/src/cli/work/store.mjs'
import { afterTest, Client, hostFor, temporaryDirectory } from './support.ts'

const entry = fileURLToPath(new URL('../../packages/hobkin/src/cli/main.mjs', import.meta.url))
const plan = {
  areas: [{ id: 'foundation', name: 'Foundation', depends: [], summary: 'Fixture contracts' }],
  questions: [
    { id: 'storage', question: 'Storage?', options: [{ id: 'disk', label: 'Disk' }, { id: 'memory', label: 'Memory' }], pick: 'memory', why: null },
    { id: 'clock', question: 'Clock?', options: [{ id: 'utc', label: 'UTC' }], pick: 'utc', why: null },
  ],
}

for (const seeded of [false, true]) {
  test(`public Ludicrous ${seeded ? 'published run' : 'new plan'} through a scripted application host cannot exercise native authority`, { timeout: 60_000 }, async t => {
    const directory = temporaryDirectory(t)
    const home = join(directory, 'home')
    const folder = join(directory, 'harbor')
    mkdirSync(folder)
    const env = { HOME: directory, HOBKIN_HOME: home, HOBKIN_TURN: '', PATH: process.env.PATH ?? '', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' }
    const git = (...args: string[]) => execFileSync('git', args, { cwd: folder, env, encoding: 'utf8' }).trim()
    git('init', '-b', 'main')
    writeFileSync(join(folder, 'README.md'), 'Fixture only\n')
    git('add', 'README.md')
    git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-m', 'Base')
    const baseCommit = git('rev-parse', 'HEAD')
    const initialized = initialize(home, { cwd: directory })
    atomicJson(join(home, 'config.json'), { ...initialized, main: { ...initialized.main, model: 'scripted/fixture' }, background: { ...initialized.background, model: 'scripted/fixture' } })
    const { slug } = chooseProject(home, folder, 'important')
    const id = 'fixture-run'
    const current = join(home, 'ludicrous', 'current.json')
    const runPath = join(home, 'ludicrous', id, 'run.json')
    const planPath = join(folder, '_specs', 'ludicrous', 'plan.json')
    if (seeded) {
      // Seed the result of planning, not approval. No planner, conductor build or transfer was run.
      const branch = `ludicrous/${slug}`
      git('checkout', '-b', branch)
      atomicJson(planPath, plan)
      git('add', '_specs')
      git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-m', 'Fixture plan')
      appendFileSync(join(home, 'work', 'projects.jsonl'), `${JSON.stringify({ slug, paused: true, ludicrous: { run: id, pausedBefore: false } })}\n`)
      atomicJson(runPath, { id, slug, name: 'Harbor', folder, remote: null, base: 'main', baseCommit, branch,
        idea: 'Fixture harbor idea', tier: 30, phase: 'plan-ready', step: null, round: null, planned: true, approved: false,
        answers: {}, startedAt: '2026-11-27T12:00:00.000Z', buildingSince: null, builtMs: 0, waitingUntil: null,
        stoppedAt: null, doneAt: null, spawned: 0, tokens: 0, pr: null, lines: [] })
      atomicJson(current, { run: id })
    }
    const ideaFile = join(directory, 'idea.txt')
    const answersFile = join(directory, 'answers.json')
    writeFileSync(ideaFile, 'Fixture harbor idea')
    atomicJson(answersFile, { storage: 'disk' })
    let modelCalls = 0
    const host = await hostFor(t, { root: home, integrationFolder: [], keychain: false, scripted: { reply: () => { modelCalls++; return { text: 'Unexpected model call' } } } })
    const client = await Client.connect(host)
    afterTest(t, () => client.close())
    await client.live()
    // A protocol observer, not a native confirmation window. No simulated approval is installed here.
    const latest = () => client.received.flatMap(message => message.type === 'state' && message.ludicrous ? [message.ludicrous] : []).at(-1)
    await client.until(() => latest() !== undefined && (latest()?.run?.id ?? null) === (seeded ? id : null), 'published Ludicrous state')
    if (seeded) assert.deepEqual(latest()?.run?.plan, plan)
    const cli = (args: string[], requestedHome = home) => new Promise<{ code: number; stdout: string; stderr: string }>(resolve => {
      execFile(process.execPath, [entry, 'ludicrous', ...args, '--json', '--home', requestedHome], { cwd: directory, env: { ...env, HOBKIN_HOME: requestedHome }, timeout: 15_000 }, (error, stdout, stderr) => resolve({ code: error ? 1 : 0, stdout, stderr }))
    })
    const read = async (...args: string[]) => {
      const result = await cli(args)
      assert.equal(result.code, 0, `${args[0]}: ${result.stderr}`)
      for (const value of [host.token, home, folder]) assert.ok(!result.stdout.includes(value))
      return JSON.parse(result.stdout)
    }
    const refuse = async (args: string[], reason: RegExp, requestedHome = home) => {
      const result = await cli(args, requestedHome)
      assert.notEqual(result.code, 0, `${args[0]} unexpectedly accepted: ${result.stdout}`)
      assert.equal(result.stdout, '')
      assert.match(result.stderr, reason)
    }
    const files = [join(home, 'work', 'projects.jsonl'), current, runPath, planPath, join(folder, 'README.md')]
    const capture = () => ({ files: files.map(path => existsSync(path) ? readFileSync(path) : null),
      runFiles: existsSync(join(home, 'ludicrous')) ? readdirSync(join(home, 'ludicrous'), { recursive: true }).sort() : [],
      head: git('rev-parse', 'HEAD'), refs: git('show-ref'), status: git('status', '--porcelain=v1', '--untracked-files=all'), modelCalls })
    const before = capture()
    if (!seeded) {
      const select = [slug, '--tier', '30', '--idea-file', ideaFile]
      for (const args of [['preflight', ...select], ['plan', ...select, '--preview']]) {
        const preview = await read(...args)
        assert.equal(preview.status, 'preview')
        assert.equal(preview.approvalVerified, false)
        assert.equal(preview.action, 'plan')
        assert.equal(preview.project, slug)
        assert.equal(preview.run, null)
        assert.equal(preview.revision, baseCommit)
        assert.equal(preview.tier, 30)
        assert.equal(preview.machine, null)
      }
      await refuse(['plan', ...select], /unavailable|declined/i)
      const wrong = join(directory, 'other-home')
      mkdirSync(join(wrong, 'client'), { recursive: true })
      // Even supplying the actual endpoint discovery record in another disposable home must not authorize it.
      writeFileSync(join(wrong, 'client', 'host.json'), readFileSync(join(home, 'client', 'host.json')))
      await refuse(['preflight', ...select], /stale/i, wrong)
      assert.deepEqual(capture(), before)
      writeFileSync(join(folder, 'README.md'), 'Changed checkout\n')
      const dirty = capture()
      await refuse(['preflight', ...select], /unavailable|stale/i)
      assert.deepEqual(capture(), dirty, 'dirty checkout cannot be cleaned or modified by admission')
      writeFileSync(join(folder, 'README.md'), 'Fixture only\n')
    } else {
      const followed = await read('follow', id)
      assert.equal(followed.run, id)
      assert.equal(followed.project, slug)
      assert.equal(followed.phase, 'plan-ready')
      assert.equal(followed.planned, true)
      assert.equal(followed.pr, null)
      assert.equal(followed.packetWorkers, null)
      const answers = ['--answers-json', answersFile]
      for (const args of [['answers', id, ...answers], ['go', id, ...answers, '--preview']]) {
        const preview = await read(...args)
        assert.equal(preview.action, 'go')
        assert.equal(preview.approvalVerified, false)
        assert.equal(preview.run, id)
        assert.equal(preview.revision, before.head)
        assert.deepEqual(preview.selected, { storage: 'disk' })
        assert.deepEqual(preview.defaults, { clock: 'utc' })
        assert.deepEqual(preview.plan, latest()?.run?.plan)
      }
      await refuse(['follow', 'missing-run'], /stale/i)
      await refuse(['go', id, ...answers], /unavailable|declined/i)
      const stop = await read('stop', id, '--preview')
      assert.equal(stop.action, 'stop')
      assert.equal(stop.approvalVerified, false)
      assert.equal(stop.phase, 'plan-ready')
      await refuse(['stop', id], /unavailable|declined/i)
      assert.equal((await read('follow', id)).phase, 'plan-ready')
      assert.equal(latest()?.run?.spawned, 0)
      assert.equal(latest()?.run?.running, 0)
    }
    assert.deepEqual(capture(), before, 'no approval, run mutation, checkout change, agent call or branch publication')
    assert.equal(modelCalls, 0)
  })
}
