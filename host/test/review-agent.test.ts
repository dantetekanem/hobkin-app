import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { askSession, checkerTier, fastTier, MODEL_DEADLINE_MS, piModelRunner, reviewTier, SCOUT_TOOLS, scoutTier, scoutTools, type PiSession, type ReviewPi } from '../src/review/agent.ts'
import { loadPiCodingAgent } from '../src/pi.ts'
import { temporaryDirectory } from './support.ts'

const home = (t: Parameters<typeof temporaryDirectory>[0], config: unknown) => {
  const root = temporaryDirectory(t)
  writeFileSync(join(root, 'config.json'), JSON.stringify(config))
  return root
}

test('the Reviewer builds a review on the high tier with high thinking, whatever effort the tier names', (t) => {
  const root = home(t, { main: { model: 'p/main', effort: 'low' }, tiers: { mid: { model: 'anthropic/claude-sonnet-5-5', effort: 'low' }, high: { model: 'anthropic/claude-opus-5-5', effort: 'low' } } })
  assert.deepEqual(reviewTier(root), { tier: 'high', model: 'anthropic/claude-opus-5-5', effort: 'high' })
})

test('a tier means for a review what it means for hobkin: one with no model of its own follows the chat model, and fast the checks model', (t) => {
  // Another tier that is set is never taken in its place: only the fast tier is set, and the Reviewer still runs on the chat model.
  assert.deepEqual(reviewTier(home(t, { main: { model: 'p/main', effort: 'medium' }, tiers: { fast: { model: 'p/fast', effort: 'low' } } })), { tier: 'main', model: 'p/main', effort: 'high' })
  assert.deepEqual(checkerTier(home(t, { main: { model: 'p/main', effort: 'xhigh' }, background: { harness: 'pi', model: 'p/checks', effort: 'minimal' }, tiers: { high: { model: 'p/high', effort: 'high' } } })), { tier: 'background', model: 'p/checks', effort: 'minimal' })
  // No checks model: Quick follows the chat model, at low.
  assert.deepEqual(checkerTier(home(t, { main: { model: 'p/main', effort: 'xhigh' } })), { tier: 'main', model: 'p/main', effort: 'low' })
  assert.equal(reviewTier(home(t, {})), null)
  assert.equal(checkerTier(home(t, {})), null)
})

test('Quick runs the blind check on the fast tier, at its own thinking up to low', (t) => {
  assert.deepEqual(checkerTier(home(t, { tiers: { fast: { model: 'p/fast', effort: 'minimal' }, mid: { model: 'p/mid', effort: 'low' } } })), { tier: 'fast', model: 'p/fast', effort: 'minimal' })
  // A tier set to think harder runs it at low, and so does the checks model; off, minimal and low run as set.
  const efforts = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']
  assert.deepEqual(efforts.map((effort) => checkerTier(home(t, { tiers: { fast: { model: 'p/fast', effort } } }))?.effort), ['off', 'minimal', 'low', 'low', 'low', 'low', 'low'])
  assert.deepEqual(checkerTier(home(t, { background: { harness: 'pi', model: 'p/checks', effort: 'high' } })), { tier: 'background', model: 'p/checks', effort: 'low' })
})

test('each review role runs on the tier the user named for it', (t) => {
  const config = { main: { model: 'p/main', effort: 'medium' }, tiers: { mid: { model: 'p/mid', effort: 'low' }, max: { model: 'p/max', effort: 'xhigh' } }, review: { reviewer: 'max', quick: 'mid' } }
  assert.deepEqual(reviewTier(home(t, config)), { tier: 'max', model: 'p/max', effort: 'high' })
  assert.deepEqual(checkerTier(home(t, config)), { tier: 'mid', model: 'p/mid', effort: 'low' })
  // A name hobkin does not have is no choice: the role keeps its default.
  assert.deepEqual(reviewTier(home(t, { ...config, review: { reviewer: 'huge' } })), { tier: 'main', model: 'p/main', effort: 'high' })
})

test("an integration's questions run on the fast tier at its thinking up to low, wherever Quick points", (t) => {
  const config = { main: { model: 'p/main', effort: 'medium' }, tiers: { fast: { model: 'p/fast', effort: 'xhigh' }, mid: { model: 'p/mid', effort: 'low' } }, review: { quick: 'mid' } }
  assert.deepEqual(fastTier(home(t, config)), { tier: 'fast', model: 'p/fast', effort: 'low' })
  assert.deepEqual(checkerTier(home(t, config)), { tier: 'mid', model: 'p/mid', effort: 'low' })
  // With no fast model of its own, Fast is the checks model, then the chat model at low; with neither, nothing.
  assert.deepEqual(fastTier(home(t, { background: { harness: 'pi', model: 'p/checks', effort: 'minimal' } })), { tier: 'background', model: 'p/checks', effort: 'minimal' })
  assert.deepEqual(fastTier(home(t, { main: { model: 'p/main', effort: 'xhigh' } })), { tier: 'main', model: 'p/main', effort: 'low' })
  assert.equal(fastTier(home(t, {})), null)
})

/** A Pi session that answers when told to, or as soon as it is stopped, as Pi's does, and writes down what it was asked. */
function session() {
  const calls: string[] = []
  let answer = () => {}
  const fake: PiSession = {
    messages: [],
    prompt: async (text) => {
      calls.push(`prompt: ${text}`)
      await new Promise<void>((resolve) => (answer = resolve))
      fake.messages.push({ role: 'assistant', content: [{ type: 'text', text: 'Three units.' }] })
    },
    abort: async () => {
      calls.push('abort')
      answer()
    },
    dispose: () => void calls.push('dispose'),
  }
  return { fake, calls, answer: () => answer() }
}

test('a model call answers with what the model wrote; one stopped first is never asked, and one stopped on the way is stopped', async () => {
  const asked = session()
  const reply = askSession(asked.fake, 'Rate it.', new AbortController().signal)
  asked.answer()
  assert.equal(await reply, 'Three units.')
  assert.deepEqual(asked.calls, ['prompt: Rate it.', 'dispose'])

  // Stopped before it starts, as when the host closed while the run was on its way to the model.
  const early = session()
  await assert.rejects(askSession(early.fake, 'Rate it.', AbortSignal.abort()), /^Error: The review was stopped before its model answered\.$/)
  assert.deepEqual(early.calls, ['dispose'])

  // Stopped on the way: the session stops too, and what it wrote by then is not taken for an answer.
  const late = session()
  const stop = new AbortController()
  const stopped = askSession(late.fake, 'Rate it.', stop.signal)
  stop.abort()
  await assert.rejects(stopped, /stopped before its model answered/)
  assert.deepEqual(late.calls, ['prompt: Rate it.', 'abort', 'dispose'])
})

test('a model call still going at its deadline is stopped, and says so', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const slow = session()
  const reply = askSession(slow.fake, 'Rate it.', new AbortController().signal)
  t.mock.timers.tick(MODEL_DEADLINE_MS - 1)
  assert.deepEqual(slow.calls, ['prompt: Rate it.'], 'not before its deadline')
  t.mock.timers.tick(1)
  await assert.rejects(reply, /^Error: The model gave no answer within 10 minutes, so it was stopped\.$/)
  assert.deepEqual(slow.calls, ['prompt: Rate it.', 'abort', 'dispose'])
})

/** A stand-in for running a program once: it writes down how it was run, what the system prompt file held while it ran, and answers as told. */
function oneShot(answer: { code: number; stdout?: string; stderr?: string }) {
  const runs: { program: string; args: readonly string[]; input?: string; env?: NodeJS.ProcessEnv; system: string | null }[] = []
  const program = async (file: string, args: readonly string[], options: { input?: string; env?: NodeJS.ProcessEnv }) => {
    const at = args.indexOf('--system-prompt')
    runs.push({ program: file, args, input: options.input, env: options.env, system: at >= 0 && existsSync(args[at + 1]!) ? readFileSync(args[at + 1]!, 'utf8') : null })
    return { started: true as const, code: answer.code, signal: null, timedOut: false, aborted: false, overflow: false, stdout: Buffer.from(answer.stdout ?? ''), stderr: Buffer.from(answer.stderr ?? ''), tail: '', seconds: 1 }
  }
  return { runs, program }
}

const LAUNCHED = { main: { model: 'acme/chat', effort: 'medium' }, tiers: { high: { model: 'acme/big' }, fast: { model: 'acme/small', effort: 'low' } } }
const asked = { system: 'You review code.', prompt: 'Is this change safe?', signal: new AbortController().signal }

test('with a launcher in the home, a review model call runs the launcher’s Pi once in its one-shot mode, the question on standard input and the system prompt in a file kept only while it runs', async (t) => {
  const home = temporaryDirectory(t)
  writeFileSync(join(home, 'config.json'), JSON.stringify({ ...LAUNCHED, launcher: { command: ['company-pi', '--profile', 'work'], env: { REGION: 'north' } } }))
  const { runs, program } = oneShot({ code: 0, stdout: 'It is safe.\n' })
  const run = piModelRunner({ root: home, data: () => home, runtime: async () => ({}) as never, program })

  assert.equal(await run({ pass: 'review', ...asked }), 'It is safe.')
  const [call] = runs
  assert.equal(call!.program, 'company-pi')
  const file = call!.args[call!.args.indexOf('--system-prompt') + 1]!
  assert.deepEqual(call!.args, ['--profile', 'work', '-p', '--no-session', '--no-tools', '--no-extensions', '--no-skills', '--no-prompt-templates', '--no-themes', '--no-context-files', '--no-approve', '--model', 'acme/big', '--thinking', 'high', '--system-prompt', file])
  assert.deepEqual([call!.input, call!.system, call!.env?.REGION], [asked.prompt, asked.system, 'north'])
  assert.equal(call!.args.some((arg) => arg.includes(asked.prompt) || arg.includes(asked.system)), false, 'neither is on the command line')
  assert.equal(existsSync(file), false, 'the system prompt file is gone once the call ends')

  // The blind check, and the titles that ask the same tier, go the same way on the fast tier.
  await run({ pass: 'checker', ...asked })
  assert.deepEqual(runs[1]!.args.slice(runs[1]!.args.indexOf('--model'), runs[1]!.args.indexOf('--model') + 4), ['--model', 'acme/small', '--thinking', 'low'])
})

test('a runner pinned to the fast tier asks it for every call, even with Quick on another tier', async (t) => {
  const home = temporaryDirectory(t)
  writeFileSync(join(home, 'config.json'), JSON.stringify({ ...LAUNCHED, review: { quick: 'high' }, launcher: { command: ['company-pi'] } }))
  const { runs, program } = oneShot({ code: 0, stdout: 'ok' })
  const model = (args: readonly string[]) => args.slice(args.indexOf('--model'), args.indexOf('--model') + 4)
  await piModelRunner({ root: home, data: () => home, runtime: async () => ({}) as never, program })({ pass: 'checker', ...asked })
  await piModelRunner({ root: home, data: () => home, runtime: async () => ({}) as never, program, tier: fastTier })({ pass: 'checker', ...asked })
  assert.deepEqual(runs.map(({ args }) => model(args)), [['--model', 'acme/big', '--thinking', 'low'], ['--model', 'acme/small', '--thinking', 'low']])
})

test('a launcher that manages Pi’s extensions keeps them, and a call that fails names the model it asked for with secrets hidden', async (t) => {
  const home = temporaryDirectory(t)
  writeFileSync(join(home, 'config.json'), JSON.stringify({ ...LAUNCHED, launcher: { command: ['company-pi'], managedExtensions: true } }))
  const kept = oneShot({ code: 0, stdout: 'ok' })
  await piModelRunner({ root: home, data: () => home, runtime: async () => ({}) as never, program: kept.program })({ pass: 'review', ...asked })
  assert.equal(kept.runs[0]!.args.includes('--no-extensions'), false)

  const failing = oneShot({ code: 1, stderr: 'warming up\nAuthorization failed for token sk-live-4f8a9b2c7d1e6f3a0b5c8d2e9f7a1b3c\n' })
  const failed = piModelRunner({ root: home, data: () => home, runtime: async () => ({}) as never, program: failing.program })({ pass: 'review', ...asked })
  await assert.rejects(failed, (error: Error) => /acme\/big/.test(error.message) && /launcher/.test(error.message) && !/4f8a9b2c7d1e/.test(error.message) && /\[hidden\]/.test(error.message))
})

test("a model call says what it took, in tokens, from the model's own count, and nothing when the model gave none", async () => {
  const answering = (usage?: unknown): PiSession => {
    const fake: PiSession = {
      messages: [],
      prompt: async () => void fake.messages.push({ role: 'assistant', content: [{ type: 'text', text: 'Fine.' }], ...(usage ? { usage } : {}) }),
      abort: async () => {},
      dispose: () => {},
    }
    return fake
  }
  const took: unknown[] = []

  await askSession(answering({ input: 1200, output: 300, cacheRead: 5000, cacheWrite: 100, cost: { total: 0.02 } }), 'Rate it.', new AbortController().signal, (usage) => took.push(usage))
  await askSession(answering(), 'Rate it.', new AbortController().signal, (usage) => took.push(usage))

  // Fresh tokens are what hobkin counts as tokens: input, what was written to the cache, and output.
  assert.deepEqual(took, [{ input: 1200, output: 300, cacheRead: 5000, cacheWrite: 100, tokens: 1600, cost: 0.02 }])
})

test('scouts read a large change on the mid tier, at its own thinking, and follow the chat model when it has none', (t) => {
  assert.deepEqual(scoutTier(home(t, { main: { model: 'p/main', effort: 'high' }, tiers: { mid: { model: 'p/mid', effort: 'low' }, high: { model: 'p/high' } } })), { tier: 'mid', model: 'p/mid', effort: 'low' })
  // The checks model the fast tier follows is never taken for it.
  assert.deepEqual(scoutTier(home(t, { main: { model: 'p/main', effort: 'medium' }, background: { harness: 'pi', model: 'p/checks' }, tiers: { fast: { model: 'p/fast' } } })), { tier: 'main', model: 'p/main', effort: 'medium' })
  assert.equal(scoutTier(home(t, {})), null)
})

/** The checkout of a change, a secret beside it, and a link in the checkout that points at the secret. */
function checkout(t: Parameters<typeof temporaryDirectory>[0]) {
  const root = temporaryDirectory(t)
  const folder = join(root, 'checkout')
  mkdirSync(join(folder, 'src'), { recursive: true })
  writeFileSync(join(folder, 'src', 'charge.js'), 'export function charge(amount) {\n  return amount * 2\n}\n')
  writeFileSync(join(root, 'secret.txt'), 'the secret beside the checkout\n')
  const git = (...args: string[]) => execFileSync('git', ['-C', folder, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args])
  git('init', '--quiet')
  git('add', '.')
  git('commit', '--quiet', '-m', 'Charge')
  symlinkSync(join(root, 'secret.txt'), join(folder, 'src', 'peek.txt'))
  return { root, folder }
}

/** A scout's tools on a checkout, called as Pi calls them, each answering with its text. */
async function scoutCalls(folder: string, reads = 12) {
  const tools = scoutTools((await loadPiCodingAgent()) as unknown as ReviewPi, folder, reads)
  const call = async (name: string, params: Record<string, unknown>) => {
    const result = await tools.find((tool) => tool.name === name)!.execute('call', params, undefined, undefined, { cwd: folder })
    return result.content.map((part) => part.text ?? '').join('\n')
  }
  return { tools, call }
}

test("a scout reads only the change's checkout: a path or a link that leaves it, and git's own folder, are refused", async (t) => {
  const { root, folder } = checkout(t)
  const { tools, call } = await scoutCalls(folder)
  assert.deepEqual(tools.map((tool) => tool.name), [...SCOUT_TOOLS])
  assert.match(await call('read', { path: 'src/charge.js' }), /return amount \* 2/)
  for (const path of ['../secret.txt', join(root, 'secret.txt'), 'src/peek.txt', '.git/config']) await assert.rejects(call('read', { path }), /not one of the change's files/, path)
  assert.match(await call('grep', { pattern: 'amount \\* 2' }), /^src\/charge\.js:2:/m)
  assert.match(await call('grep', { pattern: 'nothing like this' }), /^No matches found/)
  await assert.rejects(call('grep', { pattern: 'secret', path: '..' }), /not one of the change's files/)
  // The link that leaves the checkout is not even listed.
  assert.equal(await call('ls', { path: 'src' }), 'charge.js')
  await assert.rejects(call('ls', { path: '..' }), /not one of the change's files/)
})

test('past its twelve file reads, or as many searches and listings, a scout is told to answer now', async (t) => {
  const { folder } = checkout(t)
  const { call } = await scoutCalls(folder)
  for (let index = 0; index < 12; index += 1) await call('read', { path: 'src/charge.js' })
  await assert.rejects(call('read', { path: 'src/charge.js' }), /used its 12 file reads\. Read nothing more: answer now/)
  for (let index = 0; index < 12; index += 1) await call(index % 2 ? 'ls' : 'grep', index % 2 ? { path: 'src' } : { pattern: 'charge' })
  await assert.rejects(call('grep', { pattern: 'charge' }), /used its 12 searches\. Read nothing more: answer now/)
})

/** Pi as a scout's session is made with: it writes down how each session and its loader were made, and each session answers. */
function fakePi(active: () => string[]) {
  const opened: Record<string, unknown>[] = []
  const loaders: Record<string, unknown>[] = []
  const asked: string[] = []
  const tool = (name: string) => () => ({ name, execute: async () => ({ content: [] }) })
  const pi = {
    resolveCliModel: ({ cliModel }: { cliModel: string }) => ({ model: { id: cliModel } }),
    SettingsManager: { inMemory: (settings: Record<string, unknown>) => ({ settings }) },
    SessionManager: { inMemory: (cwd?: string) => ({ cwd }) },
    DefaultResourceLoader: class {
      constructor(options: Record<string, unknown>) {
        loaders.push(options)
      }
      async reload() {}
    },
    createAgentSession: async (options: Record<string, unknown>) => {
      opened.push(options)
      const session: PiSession = {
        messages: [],
        prompt: async (text) => {
          asked.push(text)
          session.messages.push({ role: 'assistant', content: [{ type: 'text', text: '{"does":"Charges the card."}' }] })
        },
        abort: async () => {},
        dispose: () => {},
        getActiveToolNames: active,
      }
      return { session }
    },
    createReadToolDefinition: tool('read'),
    createGrepToolDefinition: tool('grep'),
    createLsToolDefinition: tool('ls'),
  }
  return { pi: pi as unknown as ReviewPi, opened, loaders, asked }
}

test("a scout is one Pi session in the change's checkout with only read, grep and ls and nothing else loaded, and a session with any other tool is never asked", async (t) => {
  const root = home(t, { main: { model: 'p/main' }, tiers: { mid: { model: 'p/mid', effort: 'low' } } })
  const { folder } = checkout(t)
  let active = ['read', 'grep', 'ls']
  const fake = fakePi(() => active)
  const took: string[] = []
  const run = piModelRunner({ root, data: () => root, runtime: async () => ({}) as never, pi: async () => fake.pi, onUsage: (call) => took.push(`${call.pass} on ${call.model}`) })
  const scout = { pass: 'scout' as const, system: 'Read one area.', prompt: 'The area.', signal: new AbortController().signal, cwd: folder, reads: 12 }

  assert.equal(await run(scout), '{"does":"Charges the card."}')
  const opened = fake.opened[0]!
  assert.deepEqual([opened.cwd, opened.tools, (opened.customTools as { name: string }[]).map((tool) => tool.name)], [folder, ['read', 'grep', 'ls'], ['read', 'grep', 'ls']])
  assert.deepEqual([opened.model, opened.thinkingLevel], [{ id: 'p/mid' }, 'low'])
  const loader = fake.loaders[0]!
  assert.deepEqual([loader.noExtensions, loader.noSkills, loader.noPromptTemplates, loader.noThemes, loader.noContextFiles, loader.systemPrompt], [true, true, true, true, true, 'Read one area.'])
  assert.equal(loader.cwd, join(root, 'client', 'review-agent'), "nothing of the checkout's own is loaded")
  assert.deepEqual(took, ['scout on p/mid'])

  // A session that came up with another tool, such as the shell, is closed before it is asked anything.
  active = ['read', 'grep', 'ls', 'bash']
  await assert.rejects(run(scout), /bash/)
  assert.deepEqual(fake.asked, ['The area.'])

  // No scout is asked without a checkout to read, or through a launcher's Pi, whose tools are not held inside it.
  assert.equal(await run({ ...scout, cwd: undefined }), null)
  writeFileSync(join(root, 'config.json'), JSON.stringify({ tiers: { mid: { model: 'p/mid' } }, launcher: { command: ['company-pi'] } }))
  assert.equal(await run(scout), null)
  assert.equal(fake.opened.length, 2)
})

test('direct model sessions notify of each failed request before retries, not cancellation or tools', async () => {
  const notices: unknown[][] = []
  let listener: ((event: { type: string; message?: { role?: string; stopReason?: string } }) => void) | undefined
  const fake: PiSession = {
    messages: [{ role: 'assistant', content: [{ type: 'text', text: 'Recovered' }] }],
    prompt: async () => {
      listener?.({ type: 'message_end', message: { role: 'assistant', stopReason: 'error' } })
      listener?.({ type: 'auto_retry_start' })
      listener?.({ type: 'message_end', message: { role: 'assistant', stopReason: 'error' } })
      listener?.({ type: 'message_end', message: { role: 'assistant', stopReason: 'aborted' } })
      listener?.({ type: 'message_end', message: { role: 'toolResult', stopReason: 'error' } })
    },
    subscribe: (next) => { listener = next; return () => { listener = undefined } },
    abort: async () => {},
    dispose: () => {},
  }
  assert.equal(await askSession(fake, 'ask', new AbortController().signal, undefined, (...args) => notices.push(args)), 'Recovered')
  assert.deepEqual(notices, [[], []])
  assert.equal(listener, undefined)
})
