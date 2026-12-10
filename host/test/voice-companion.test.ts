import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { test } from 'node:test'
import { runHarness } from 'hobkin/src/cli/harnesses.mjs'
import {
  buildVoiceCompanionDirections, clampCompanionEffort, createHostCompanionRunner, createVoiceCompanionRunner,
  normalizeSpokenCompanionAnswer, resolveVoiceCompanionCwd, VOICE_COMPANION_FAST_TIMEOUT_MS, VOICE_COMPANION_SMART_TIMEOUT_MS,
  VoiceCompanionCancelledError, VoiceCompanionTimeoutError, type VoiceCompanionRequest, type VoiceCompanionRunnerDeps,
  type VoiceCompanionTurnResult,
} from '../src/voice/companion.ts'
import { temporaryDirectory } from './support.ts'

// The host's ambient declaration exposes the runner, but not the CLI argument builder.
const { buildInvocation } = await import('hobkin/src/cli/harnesses.mjs' as string) as {
  buildInvocation(request: object): { command: string; args: string[] }
}

const request: VoiceCompanionRequest = { question: 'What changed?', contextText: 'A lookup from voice.', depth: 'fast', cwd: '/workspace' }
const runner = (runAgentTurn: VoiceCompanionRunnerDeps['runAgentTurn']) => createVoiceCompanionRunner({ dataRoot: () => '/unused', home: '/home', runAgentTurn })
const invocation = (cwd: string) => ({
  id: randomUUID(), harness: 'pi', purpose: 'voice-companion', model: 'test/model', effort: 'low',
  prompt: request.question, directions: 'Look up the answer.', cwd, sessionFile: join(cwd, 'turn.jsonl'),
})

test('voice companion extends normal Pi tool, skill and MCP guidance without changing project trust', t => {
  const req = invocation(temporaryDirectory(t))
  for (const launcher of [undefined, { command: ['fixture-pi'], managedExtensions: true }]) {
    const { args } = buildInvocation({ ...req, launcher, hasIntegrations: true, launcherExcludeTools: { durable: ['fixture_excluded'] } })
    for (const flag of ['--no-tools', '--no-extensions', '--no-skills', '--no-mcp', '--system-prompt', '--approve']) assert.ok(!args.includes(flag), flag)
    assert.equal(args[args.indexOf('--append-system-prompt') + 1], req.directions)
    if (launcher) {
      assert.equal(args[args.indexOf('--exclude-tools') + 1], 'fixture_excluded')
      const paths = args.filter((_, i) => args[i - 1] === '--extension').map(path => basename(path))
      for (const path of ['load-skill-extension.mjs', 'code-tool-crash.mjs', 'cache-notice-extension.mjs', 'integration-extension.mjs']) assert.ok(paths.includes(path), path)
      assert.ok(!buildInvocation({ ...req, launcher }).args.some(arg => arg.endsWith('/integration-extension.mjs')))
    }
  }
  assert.throws(() => buildInvocation({ ...req, directions: '   ' }), /directions/)
  assert.throws(() => buildInvocation({ ...req, directions: 1 }), /directions/)
  assert.doesNotThrow(() => buildInvocation({ ...req, directions: undefined }))
})

test('runHarness passes the offer and launcher environment to the same process without changing its request', async t => {
  const req = Object.freeze({ ...invocation(temporaryDirectory(t)), launcher: { command: ['fixture-pi'], env: { FIXTURE_HINT: 'kept' } } })
  const offer = { tools: [], hooked: 'all' }
  let launched: { args: string[]; env: Record<string, string> } | undefined
  await runHarness(req, {
    integrations: { host: {}, offer, agent: 'fixture' }, teamsDir: req.cwd,
    startProcess: (input: NonNullable<typeof launched>) => { launched = input; throw Error('Captured without starting a process.') },
  })
  assert.ok(launched)
  assert.equal(launched.env.FIXTURE_HINT, 'kept')
  assert.deepEqual(JSON.parse(launched.env.HOBKIN_INTEGRATIONS!), offer)
  assert.ok(launched.args.some(arg => arg.endsWith('/integration-extension.mjs')))
  assert.ok(!Object.hasOwn(req, 'hasIntegrations'))
})

test('each lookup uses its own signal and depth budgets; effort never exceeds its cap', async () => {
  const turns: Array<Parameters<VoiceCompanionRunnerDeps['runAgentTurn']>[0]> = []
  const run = runner(async turn => { turns.push(turn); return { status: 'done', text: 'The change is ready.' } })
  for (const depth of ['fast', 'smart'] as const) {
    const result = await run({ ...request, depth })
    assert.equal(result.answer, 'The change is ready.')
    assert.ok(result.durationMs >= 0)
  }
  assert.deepEqual(turns.map(turn => [turn.tier, turn.maxEffort, turn.timeoutMs]), [
    ['fast', 'low', VOICE_COMPANION_FAST_TIMEOUT_MS], ['high', 'medium', VOICE_COMPANION_SMART_TIMEOUT_MS],
  ])
  assert.notEqual(turns[0]!.signal, turns[1]!.signal)
  assert.ok(turns[0]!.prompt.includes(request.question) && turns[0]!.prompt.includes(request.contextText))
  assert.equal(turns[0]!.cwd, request.cwd)
  for (const cap of ['low', 'medium'] as const) {
    for (const high of ['high', 'xhigh', 'medium']) assert.equal(clampCompanionEffort(high, cap), cap)
    for (const low of ['off', 'minimal', 'low']) assert.equal(clampCompanionEffort(low, cap), low)
  }
})

test('timeout aborts the turn and is not misreported as caller cancellation or a harness interruption', async () => {
  let interrupted = false
  const run = runner(({ signal }) => new Promise(resolve => signal.addEventListener('abort', () => {
    interrupted = true
    resolve({ status: 'interrupted' })
  }, { once: true })))
  await assert.rejects(run({ ...request, timeoutMs: 10 }), error => error instanceof VoiceCompanionTimeoutError && error.timeoutMs === 10)
  assert.ok(interrupted)
})

test('caller cancellation before or during a lookup wins promptly even when the turn does not settle', async () => {
  let calls = 0
  let inner: AbortSignal | undefined
  const controller = new AbortController()
  const run = runner(({ signal }) => { calls++; inner = signal; return new Promise<VoiceCompanionTurnResult>(() => {}) })
  const active = run({ ...request, signal: controller.signal })
  controller.abort('private caller reason')
  await assert.rejects(active, VoiceCompanionCancelledError)
  await assert.rejects(run({ ...request, signal: controller.signal }), VoiceCompanionCancelledError)
  assert.ok(inner?.aborted)
  assert.equal(calls, 1)
})

test('both returned and thrown failures and spoken answers scrub credentials', async () => {
  const secrets = ['fixture-bearer', `AIza${'a'.repeat(25)}`, `glpat-${'b'.repeat(20)}`, 'short-private', 'phrase with spaces']
  const line = `Failure: token: Bearer ${secrets[0]} ${secrets[1]} ${secrets[2]} API_KEY=${secrets[3]} "password":"${secrets[4]}"`
  const clean = (text: string) => {
    for (const value of secrets) assert.ok(!text.includes(value))
    assert.match(text, /Failure/)
  }
  clean(normalizeSpokenCompanionAnswer(line))
  for (const run of [runner(async () => ({ status: 'failed', error: line })), runner(async () => { throw Error(line) })]) {
    await assert.rejects(run(request), error => { assert.ok(error instanceof Error); clean(error.message); return true })
  }
})

test('explicit slug, basename or folder takes precedence over the open agent; home is the final fallback', () => {
  const home = '/home/fixture', checkout = join(home, 'checkout'), open = join(home, 'open'), folder = join(home, 'folder')
  const options = { home, openAgentCwd: open, projects: [{ slug: 'registered', path: checkout }], exists: (p: string) => [home, checkout, open, folder].includes(p) }
  for (const projectOrFolder of ['REGISTERED', 'CHECKOUT', checkout]) assert.equal(resolveVoiceCompanionCwd({ ...options, projectOrFolder }), checkout)
  for (const projectOrFolder of ['~/folder', folder]) assert.equal(resolveVoiceCompanionCwd({ ...options, projectOrFolder }), folder)
  assert.equal(resolveVoiceCompanionCwd({ ...options, projectOrFolder: '/missing' }), open)
  assert.equal(resolveVoiceCompanionCwd({ ...options, openAgentCwd: '/missing' }), home)
})

test('markdown and links become speakable text; a long passage ends at a sentence or word', () => {
  const spoken = normalizeSpokenCompanionAnswer('[COMPANION RESULT]\n# Status\n- **Ready.**\n```text\nnot spoken\n```\n| Plan | Status |\n| --- | :---: |\n| _Next_ | Go. |\n[Details](https://example.test/path) at https://example.test/test. <context>Complete.</context>')
  assert.equal(spoken, 'Status Ready. Plan Status Next Go. Details at the linked page. Complete.')
  assert.equal(normalizeSpokenCompanionAnswer(`Ready. ${'long '.repeat(400)}`), 'Ready.')
  assert.ok(normalizeSpokenCompanionAnswer('word '.repeat(400)).length <= 1400)
})

test('read-only directions are the default and actions require explicit permission', () => {
  const directions = buildVoiceCompanionDirections()
  assert.equal(buildVoiceCompanionDirections({ allowActions: false }), directions)
  for (const term of ['read-only', 'delete files', 'push', 'send emails', 'calendar events', 'destructive commands', 'actively verify', 'spoken aloud']) assert.ok(directions.toLowerCase().includes(term), term)
  const actions = buildVoiceCompanionDirections({ allowActions: true })
  assert.ok(!actions.includes('strictly read-only'))
  assert.match(actions, /only actions the user explicitly requested/)
})

test('the live launcher receives the tier binding, answers an offered tool as this turn, and leaves no session behind', async t => {
  const root = temporaryDirectory(t)
  const fixture = join(root, 'fixture.mjs')
  // A local RPC peer, not a model: ask the parent for one offered tool and end with its response.
  writeFileSync(fixture, `
    import { createInterface } from 'node:readline';
    import { writeFileSync } from 'node:fs';
    const flag = name => process.argv[process.argv.indexOf(name) + 1];
    const send = message => console.log(JSON.stringify(message));
    const [provider, id] = flag('--model').split('/');
    const thinkingLevel = flag('--thinking'), sessionId = 'fixture-session';
    const session = flag('--session'), offer = JSON.parse(process.env.HOBKIN_INTEGRATIONS);
    writeFileSync(session, 'temporary session');
    writeFileSync('receipt.json', JSON.stringify({session, id, thinkingLevel, tools: offer.tools.map(t => t.name)}));
    for await (const line of createInterface({ input: process.stdin })) {
      const cmd = JSON.parse(line);
      const reply = data => send({type: 'response', id: cmd.id, command: cmd.type, success: true, data});
      if (cmd.type === 'get_state') reply({sessionId, model: {provider, id}, thinkingLevel});
      else if (cmd.type === 'get_session_stats') reply({sessionId});
      else if (cmd.type === 'prompt') {
        reply({disposition: 'started'});
        send({type: 'extension_ui_request', method: 'input', title: 'hobkin/bridge', id: 'fixture-call',
          placeholder: JSON.stringify({op: 'integration_tool', name: offer.tools[0].name, id: 'fixture-call', params: {}})});
      } else if (cmd.type === 'extension_ui_response') {
        const answer = JSON.parse(cmd.value).result.text;
        send({type: 'message_end', message: {role: 'assistant', stopReason: 'stop', content: [{type: 'text', text: answer}]}});
        send({type: 'agent_settled'});
      } else reply();
    }
  `)
  const agents: string[] = [], sessions = new Set<string>()
  const tool = { name: 'fixture_lookup', description: 'Read fixture data.', parameters: { type: 'object' } }
  const run = createHostCompanionRunner({
    home: root, dataRoot: () => root, isLive: () => true, fallbackRunner: async () => assert.fail('unexpected fallback'),
    getApp: () => ({
      config: {
        tiers: { fast: { model: 'test/quick', effort: 'high' }, high: { model: 'test/careful', effort: 'xhigh' } },
        launcher: { command: [process.execPath, fixture], env: { PI_CODING_AGENT_DIR: join(root, 'pi') } },
      },
      integrations: {
        tools: () => [{ ...tool, agents: ['durable'] }, { ...tool, name: 'fixture_main', agents: ['main'] }],
        callTool: async (name: string, _params: object, context: { agent: string }) => {
          assert.equal(name, tool.name); agents.push(context.agent); return { text: 'Verified by a fixture.' }
        },
      },
    }),
  })
  for (const depth of ['fast', 'smart'] as const) {
    assert.equal((await run({ ...request, depth, cwd: root, timeoutMs: 3000 })).answer, 'Verified by a fixture.')
    const { session, id, thinkingLevel, tools } = JSON.parse(readFileSync(join(root, 'receipt.json'), 'utf8'))
    assert.deepEqual([id, thinkingLevel], depth === 'fast' ? ['quick', 'low'] : ['careful', 'medium'])
    assert.deepEqual(tools, [tool.name])
    assert.ok(!existsSync(dirname(session)))
    sessions.add(session)
  }
  assert.equal(sessions.size, 2)
  assert.equal(new Set(agents).size, 2)
  for (const id of agents) assert.match(id, /^voice-companion:[0-9a-f-]{36}$/)
})

test('scripted hosts never access live config or integrations and use only the supplied fallback', async () => {
  const run = createHostCompanionRunner({
    home: request.cwd, getApp: () => assert.fail('must not open live app'), dataRoot: () => assert.fail('must not read live config'), isLive: () => false,
    fallbackRunner: async ({ depth, prompt, system, signal }) => {
      assert.equal(depth, 'smart'); assert.match(system, /read-only/); assert.ok(prompt.includes(request.question)); assert.ok(!signal.aborted)
      return '**Scripted answer.**'
    },
  })
  assert.equal((await run({ ...request, depth: 'smart' })).answer, 'Scripted answer.')
})
