import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { afterTest, Client, hostFor, temporaryDirectory } from './support.ts'

const execute = promisify(execFile)
const cli = fileURLToPath(import.meta.resolve('hobkin/src/cli/main.mjs'))

// Only the job session file is synthetic: the scripted runner creates a completed run and report,
// but intentionally doesn't create a Pi transcript. No real session or provider is involved.
test('public saved-run command inspects the correct terminal branch through the real host without changing the report', { timeout: 30_000 }, async t => {
  const root = join(temporaryDirectory(t), 'home')
  const dir = join(root, 'routines', 'daily')
  mkdirSync(dir, { recursive: true })
  const routine = { id: 'outline-demo', title: 'Outline fixture', at: '09:00', timezone: 'UTC', enabled: false, harness: 'pi', effort: 'medium', cwd: root, context: [] }
  writeFileSync(join(dir, 'outline-demo.md'), `---\n${JSON.stringify(routine)}\n---\nFixture job.\n`)
  let modelCalls = 0
  const host = await hostFor(t, { root, integrationFolder: [], keychain: false, scripted: { reply: () => { modelCalls++; return { text: 'Fixture' } } } })
  const client = await Client.connect(host)
  afterTest(t, () => client.close())
  await client.live()
  const { run } = await client.run<{ run: string }>('routine.run', { id: routine.id })
  await client.until(({ snapshot }) => !!snapshot.completedJobReports?.[run] && !!snapshot.telemetry?.runs.some(row => row.runId === run && row.status === 'completed' && row.sessionId), 'the scripted job has a published report and ended session')
  const report = client.view.snapshot.completedJobReports![run]!.id
  const session = client.view.snapshot.telemetry!.runs.find(row => row.runId === run)!.sessionId!
  assert.match(session, /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i)
  const job = join(root, 'jobs', `${session}.jsonl`)
  const at = '2026-01-10T09:00:00.000Z'
  const message = (id: string, parentId: string | null, value: object) => ({ type: 'message', id, parentId, timestamp: at, message: value })
  const transcript = [
    { type: 'session', version: 3, id: session },
    message('u', null, { role: 'user', content: 'private-fixture: prompt' }),
    message('sibling', 'u', { role: 'assistant', content: [{ type: 'toolCall', name: 'bash', id: 'sibling-call', arguments: {} }] }),
    message('a', 'u', { role: 'assistant', content: [{ type: 'thinking', thinking: 'private-fixture: reasoning' }, { type: 'toolCall', name: 'read', id: 'branch-call', arguments: { path: 'private-fixture: path' } }] }),
    message('t', 'a', { role: 'toolResult', toolName: 'read', toolCallId: 'branch-call', content: [{ type: 'text', text: 'private-fixture: tool output' }] }),
  ].map(row => JSON.stringify(row)).join('\n') + '\n'
  mkdirSync(join(root, 'jobs'), { recursive: true })
  writeFileSync(job, transcript, { flag: 'wx', mode: 0o600 })
  const fromCli = async (...args: string[]) => (await execute(process.execPath, [cli, 'reports', ...args, '--home', root], {
    cwd: root, encoding: 'utf8', timeout: 12_000, env: { HOME: root, HOBKIN_HOME: root, PATH: process.env.PATH ?? '' },
  })).stdout
  const readState = async () => (JSON.parse(await fromCli('list', '--json')) as { id: string; read: string }[]).find(row => row.id === report)?.read
  const before = await readState()
  assert.equal(before, 'unread')
  const calls = modelCalls
  const output = await fromCli('saved-run', report, '--json')
  const outline = JSON.parse(output)
  assert.equal(outline.report, report)
  assert.equal(outline.source, 'saved-branch-outline')
  assert.equal(outline.total, outline.entries.length)
  assert.equal(outline.omitted, 0)
  assert.equal(outline.skippedFinal, false)
  const contains = (kind: string, tool: string | null) => outline.entries.some((entry: { kind: string; tool: string | null }) => entry.kind === kind && entry.tool === tool)
  assert.ok(contains('user-message', null))
  assert.ok(contains('tool-call', 'read'))
  assert.ok(contains('tool-result', 'read'))
  assert.doesNotMatch(output, /private-fixture|sibling|branch-call|\bbash\b/)
  assert.equal(readFileSync(job, 'utf8'), transcript)
  assert.equal(await readState(), before)
  assert.equal(modelCalls, calls)
})
