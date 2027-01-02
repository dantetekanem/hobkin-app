import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { readFileSync, writeFileSync } from 'node:fs'
import { delimiter, join } from 'node:path'
import { PassThrough } from 'node:stream'
import { test } from 'node:test'
import type { SignInProgram } from '../../shared/protocol/setup.ts'
import { Unavailable } from '../src/commands.ts'
import type { PiRun } from '../src/pi/install.ts'
import type { NodeFetch } from '../src/pi/node.ts'
import { CLAUDE_INSTALLER, installClaude, installCommandLineTools, installQmd, programSetup, QMD_VERSION } from '../src/setup/programs.ts'
import { download, MAX_TEXT_BYTES } from '../src/setup/run.ts'
import { ProgramSignIns, signInPage, type SignInChild, type SignInSpawn } from '../src/setup/sign-in.ts'
import { afterTest, Client, hostFor, temporaryDirectory } from './support.ts'

interface Ran { file: string; args: string[]; env: NodeJS.ProcessEnv; script?: string }

/** Stands in for running a program: it writes down what ran, and fails as `fail` says. Nothing runs. */
function fakeRun(calls: Ran[], fail?: { stderr: string }): PiRun {
  return (file, args, options, done) => {
    // The installer script is read while it is there: it is gone once the install ends.
    const script = file === '/bin/bash' ? readFileSync(args[0]!, 'utf8') : undefined
    calls.push({ file, args: [...args], env: options.env, ...(script ? { script } : {}) })
    if (fail) return done(Object.assign(Error('Command failed'), { code: 1 }), '', fail.stderr)
    done(null, '', '')
  }
}

const serve = (files: Record<string, string | number | Response>, inits: Parameters<NodeFetch>[1][] = []): NodeFetch => async (url, init) => {
  inits.push(init)
  const served = files[url]
  if (served instanceof Response) return served
  if (typeof served === 'number' || served === undefined) return new Response('Not Found', { status: typeof served === 'number' ? served : 404 })
  return new Response(served)
}

async function failureOf(work: Promise<unknown>): Promise<Error> {
  const error = await work.then(() => null, (thrown: unknown) => thrown as Error)
  assert.ok(error instanceof Error, 'it failed')
  return error
}

test("git: the press asks the Mac for Apple's own installer of its command line tools, which finishes in its own window", async () => {
  const calls: Ran[] = []
  assert.deepEqual(await installCommandLineTools({ run: fakeRun(calls) }), { finished: false })
  assert.deepEqual(calls.map(({ file, args }) => [file, ...args]), [['/usr/bin/xcode-select', '--install']])

  const refused = await failureOf(installCommandLineTools({ run: fakeRun([], { stderr: 'xcode-select: error: command line tools are already installed\n' }) }))
  assert.match(refused.message, /^Apple's installer for the command line tools did not open\./)
  assert.match(refused.message, /already installed/)
})

test("Claude Code: refuses unverified remote script execution, verifies SHA-256, scrubs secrets, and rejects non-HTTPS redirects or oversized bodies", async () => {
  const calls: Ran[] = []
  const script = '#!/bin/bash\necho installing\n'
  const expectedSha256 = createHash('sha256').update(script, 'utf8').digest('hex')
  const env = {
    PATH: '/usr/bin:/bin',
    HOME: '/home.invalid',
    ANTHROPIC_API_KEY: 'sk-ant-secret',
    OPENAI_API_KEY: 'sk-openai-secret',
    GH_TOKEN: 'ghp_secret',
    HOBKIN_TURN: 'turn-secret',
  }

  // Fails closed when no pinned SHA-256 is supplied (production default for mutable claude.ai/install.sh).
  const unpinned = await failureOf(installClaude({ fetch: serve({ [CLAUDE_INSTALLER]: script }), run: fakeRun(calls), env }))
  assert.ok(unpinned instanceof Unavailable)
  assert.match(unpinned.message, /unverified remote installer script/)
  assert.equal(calls.length, 0, 'never runs unverified script')

  const inits: Parameters<NodeFetch>[1][] = []
  assert.deepEqual(await installClaude({ fetch: serve({ [CLAUDE_INSTALLER]: script }, inits), run: fakeRun(calls), env, expectedSha256 }), { finished: true })
  assert.equal(calls.length, 1)
  assert.equal(calls[0]!.file, '/bin/bash')
  assert.equal(calls[0]!.script, script, "the script claude.ai served, whole")
  assert.equal(calls[0]!.env.HOME, '/home.invalid', "keeps HOME so it installs into ~/.local/bin")
  assert.equal(calls[0]!.env.PATH, '/usr/bin:/bin')
  assert.equal(calls[0]!.env.ANTHROPIC_API_KEY, undefined, 'ambient secrets are stripped')
  assert.equal(calls[0]!.env.OPENAI_API_KEY, undefined)
  assert.equal(calls[0]!.env.GH_TOKEN, undefined)
  assert.equal(calls[0]!.env.HOBKIN_TURN, undefined)
  assert.equal(inits[0]!.credentials, 'omit')
  assert.equal(inits[0]!.redirect, 'manual')

  const wrongHash = await failureOf(installClaude({ fetch: serve({ [CLAUDE_INSTALLER]: '#!/bin/bash\necho evil\n' }), run: fakeRun(calls), env, expectedSha256 }))
  assert.match(wrongHash.message, /did not match its expected SHA-256/)

  const httpRedirect = new Response('', { status: 302, headers: { location: 'http://evil.invalid/install.sh' } })
  const redirected = await failureOf(installClaude({ fetch: serve({ [CLAUDE_INSTALLER]: httpRedirect }), run: fakeRun(calls), env, expectedSha256 }))
  assert.match(redirected.message, /non-HTTPS/)

  const huge = await failureOf(download(serve({ 'https://example.invalid/huge': '#!/bin/bash\n' + 'a'.repeat(MAX_TEXT_BYTES + 16) }), 'https://example.invalid/huge', 'example', 5000, (answer) => answer.text()))
  assert.match(huge.message, /size limit/)

  const page = await failureOf(installClaude({ fetch: serve({ [CLAUDE_INSTALLER]: '<html>Sorry</html>' }), run: fakeRun(calls), env, expectedSha256 }))
  assert.match(page.message, /did not answer with Claude Code's installer/)
  const down = await failureOf(installClaude({ fetch: serve({ [CLAUDE_INSTALLER]: 503 }), run: fakeRun(calls), env, expectedSha256 }))
  assert.match(down.message, /claude\.ai answered 503/)
  assert.equal(calls.length, 1, 'nothing else ran')

  const failed = await failureOf(installClaude({ fetch: serve({ [CLAUDE_INSTALLER]: script }), run: fakeRun([], { stderr: 'Checksum verification failed\n' }), env, expectedSha256 }))
  assert.match(failed.message, /^Anthropic's installer could not install Claude Code\.\nChecksum verification failed$/)
})

test('qmd: npm installs the qmd hobkin was tried with, its scripts off, with the Node beside npm first on the PATH and secrets stripped', async () => {
  const calls: Ran[] = []
  const npm = '/home.invalid/.hobkin/client/node/bin/npm'

  assert.deepEqual(
    await installQmd({
      findNpm: () => npm,
      run: fakeRun(calls),
      env: { PATH: '/usr/bin', HOME: '/home.invalid', ANTHROPIC_API_KEY: 'sk-secret', HOBKIN_TURN: 'turn' },
    }),
    { finished: true },
  )
  assert.deepEqual(calls.map(({ file, args }) => [file, ...args]), [[npm, 'install', '-g', '--ignore-scripts', `@tobilu/qmd@${QMD_VERSION}`]])
  assert.equal(calls[0]!.env.PATH?.split(delimiter)[0], '/home.invalid/.hobkin/client/node/bin')
  assert.equal(calls[0]!.env.ANTHROPIC_API_KEY, undefined)
  assert.equal(calls[0]!.env.HOBKIN_TURN, undefined)

  const none = await failureOf(installQmd({ findNpm: () => null, run: fakeRun(calls) }))
  assert.ok(none instanceof Unavailable)
  const failed = await failureOf(installQmd({ findNpm: () => npm, run: fakeRun([], { stderr: 'npm error code ENOTFOUND\n' }) }))
  assert.match(failed.message, /^npm could not install qmd\.\nnpm error code ENOTFOUND$/)
})

test('only a live host handed an install offers it and runs it, and a scripted one changes nothing', async () => {
  const ran: string[] = []
  const installers = { gh: async () => (ran.push('gh'), { finished: true }), git: async () => (ran.push('git'), { finished: false }) }

  const live = programSetup({ live: true, installers, installable: (name) => name !== 'git' })
  assert.deepEqual(['git', 'gh', 'claude', 'qmd'].map((name) => live.offers.install(name as never)), [false, true, false, false])
  assert.deepEqual(await live.handlers['setup.install-program']!({ name: 'gh' }), { finished: true })
  assert.ok((await failureOf(Promise.resolve().then(() => live.handlers['setup.install-program']!({ name: 'git' })))) instanceof Unavailable, 'not on this Mac')
  assert.ok((await failureOf(Promise.resolve().then(() => live.handlers['setup.install-program']!({ name: 'qmd' })))) instanceof Unavailable, 'not handed one')
  assert.equal(live.offers.signIn('gh'), false, 'no sign-ins handed in')

  const scripted = programSetup({ live: false, installers })
  assert.equal(scripted.offers.install('gh'), false)
  const refused = await failureOf(Promise.resolve().then(() => scripted.handlers['setup.install-program']!({ name: 'gh' })))
  assert.match(refused.message, /scripted development host/)
  assert.deepEqual(ran, ['gh'])
})

/** A program's sign-in as a test plays it: what it prints, how it ends, and what was typed into it. */
class FakeChild extends EventEmitter implements SignInChild {
  stdout = new PassThrough()
  stderr = new PassThrough()
  stdin = new PassThrough()
  typed: string[] = []
  killed = false
  constructor() {
    super()
    this.stdin.on('data', (chunk) => this.typed.push(String(chunk)))
  }
  kill(): boolean {
    this.killed = true
    setImmediate(() => this.emit('exit', null))
    return true
  }
  end(code: number) {
    this.emit('exit', code)
  }
}

interface SignInsOptions {
  promptMs?: number
  signInMs?: number
  graceMs?: number
  /** How what runs after a sign-in ends, such as `gh auth setup-git`. It goes through by default. */
  afterwards?: { stderr: string }
}

function signIns(find: (name: SignInProgram) => string | null = (name) => `/bin.invalid/${name}`, { afterwards, ...timing }: SignInsOptions = {}) {
  const started: { file: string; args: string[]; env: NodeJS.ProcessEnv; child: FakeChild }[] = []
  const spawn: SignInSpawn = (file, args, env) => {
    const child = new FakeChild()
    started.push({ file, args: [...args], env, child })
    return child
  }
  // Nothing after a sign-in runs for real: `gh auth setup-git` would write the global git config.
  const ranAfter: Ran[] = []
  const run = fakeRun(ranAfter, afterwards)
  return { started, ranAfter, signIns: new ProgramSignIns({ find, spawn, run, env: () => ({ PATH: '/usr/bin', HOME: '/home.invalid' }), ...timing }) }
}

const settled = () => new Promise((resolve) => setImmediate(resolve))

test('a split URL is complete and the receipt survives exit before wait', async () => {
  const { signIns: all, started } = signIns()
  const url = 'https://claude.ai/oauth/authorize?client_id=fixture&state=valid'
  const result = all.start('claude')
  for (const byte of url + '\n') started[0]!.child.stdout.write(byte)
  const prompt = await result
  assert.equal(prompt.url, url)
  started[0]!.child.end(0)
  await settled()
  assert.equal((await all.wait('claude', prompt.attempt)).signedIn, true)
  assert.throws(() => all.paste('claude', 'spent', prompt.attempt), Unavailable)
})

test('replacement and cancel settle an uncooperative child without stale paste or git setup', async () => {
  const { signIns: all, started, ranAfter } = signIns(undefined, { graceMs: 1 })
  const prompt = all.start('claude')
  started[0]!.child.stdout.write('https://claude.ai/oauth\n')
  const older = (await prompt).attempt
  const next = all.start('claude')
  started[1]!.child.stdout.write('https://claude.ai/oauth\n')
  assert.notEqual(older, (await next).attempt)
  assert.throws(() => all.paste('claude', 'stale', older), Unavailable)
  assert.throws(() => all.cancel('claude', older), Unavailable)
  assert.equal((await all.wait('claude', older)).signedIn, false)
  assert.deepEqual(started[1]!.child.typed, [])
  all.close()
  const gh = all.start('gh')
  const child = started[2]!.child
  const killed = Promise.withResolvers<void>()
  child.kill = (signal?: NodeJS.Signals) => { if (signal === 'SIGKILL') killed.resolve(); return true }
  child.stderr.write('one-time code: AAAA-BBBB\nhttps://github.com/login/device\n')
  const { attempt } = await gh
  const receipt = all.wait('gh', attempt)
  all.cancel('gh', attempt)
  assert.equal((await receipt).signedIn, false)
  await killed.promise
  child.end(0)
  assert.deepEqual(ranAfter, [])
})

test("gh: its web sign-in runs without a terminal, and the window gets GitHub's page and the one-time code", async () => {
  const { started, signIns: all } = signIns()
  const prompt = all.start('gh')
  await settled()

  const [{ file, args, env, child }] = started as [(typeof started)[number]]
  assert.equal(file, '/bin.invalid/gh')
  assert.deepEqual(args, ['auth', 'login', '--web', '--hostname', 'github.com', '--git-protocol', 'https'])
  assert.equal(env.GH_PROMPT_DISABLED, '1')
  assert.equal(env.HOME, '/home.invalid')

  // gh's own words without a terminal (cli/cli internal/authflow/flow.go), on stderr.
  child.stderr.write('\n! First copy your one-time code: AB12-CD34\n')
  child.stderr.write('Open this URL to continue in your web browser: https://github.com/login/device\n')
  const { attempt } = await prompt
  assert.deepEqual(await prompt, { attempt, name: 'gh', url: 'https://github.com/login/device', code: 'AB12-CD34', pastes: false })

  const ended = all.wait('gh', attempt)
  child.stderr.write('✓ Authentication complete.\n- gh config set -h github.com git_protocol https\n✓ Logged in as someone\n')
  child.end(0)
  assert.deepEqual(await ended, { signedIn: true, message: null })
  assert.deepEqual(await all.wait('gh', attempt), await ended)
})

// cli/cli v2.105.0 internal/config/config.go enables clipboard by default. The two successful
// DisplayCode branches in internal/authflow/flow.go print different notices before BrowseURL.
const devicePage = 'https://github.com/login/device'
const openPage = `Open this URL to continue in your web browser: ${devicePage}\n`
const clipboardNotice = '! One-time code (AB12-CD34) copied to clipboard\n'

test('gh 2.105.0: the default clipboard transcript crosses real child pipes and still waits for approval', async (t) => {
  const home = temporaryDirectory(t)
  const file = join(home, 'gh')
  // A local stand-in only. Never call gh, a browser, the clipboard, the network or git.
  writeFileSync(file, `#!/bin/sh\nprintf '%s' '\n${clipboardNotice}${openPage}' >&2\nIFS= read -r input\nexit 1\n`, { mode: 0o700 })
  const ranAfter: Ran[] = []
  const all = new ProgramSignIns({ find: () => file, env: () => ({ HOME: home }), run: fakeRun(ranAfter), promptMs: 3000 })
  afterTest(t, () => all.close())
  const prompt = await all.start('gh')
  assert.deepEqual(prompt, { attempt: prompt.attempt, name: 'gh', url: devicePage, code: 'AB12-CD34', pastes: false })
  assert.throws(() => all.paste('gh', 'not accepted', prompt.attempt), Unavailable)
  all.cancel('gh', prompt.attempt)
  assert.deepEqual(await all.wait('gh', prompt.attempt), { signedIn: false, message: null })
  assert.deepEqual(ranAfter, [])
})

test('gh: a split clipboard notice and device URL are read whole, never repeated on failure', async () => {
  const { started, signIns: all, ranAfter } = signIns(undefined, { promptMs: 250 })
  const result = all.start('gh')
  const { child } = started[0]!
  const colored = clipboardNotice.replace('AB12-CD34', '\x1b[1mAB12-CD34\x1b[0m')
  for (const byte of colored + openPage) child.stderr.write(byte)
  const { attempt, code, url } = await result
  assert.equal(code, 'AB12-CD34')
  assert.equal(url, devicePage)
  child.stderr.write('authorization denied for AB12-CD34\n')
  child.end(1)
  const end = await all.wait('gh', attempt)
  assert.equal(end.signedIn, false)
  assert.doesNotMatch(end.message ?? '', /AB12-CD34|copied to clipboard/)
  assert.deepEqual(ranAfter, [])
})

test('gh: failed clipboard copy falls back to the original prompt even after an unrelated URL', async () => {
  const { started, signIns: all } = signIns(undefined, { promptMs: 250 })
  const result = all.start('gh')
  const { child } = started[0]!
  child.stderr.write('! Failed to copy one-time code to clipboard\n  See https://github.com/cli/cli\n')
  child.stderr.write(`! First copy your one-time code: AB12-CD34\n${openPage}`)
  const { attempt, url } = await result
  all.cancel('gh', attempt)
  assert.equal(url, devicePage)
})

test('gh: a missing or untrusted challenge gives a safe, actionable diagnostic, not raw output', async () => {
  for (const [transcript, missing] of [
    ['', /connection/i],
    [`! One-time code (AB12-CD34X) copied to clipboard\n${openPage}`, /one-time code/i],
    [clipboardNotice + devicePage, /device page/i],
    [`one-time code: AB12-CD34\n${devicePage}?private=secret\n`, /device page/i],
    [`one-time code: AB12-CD34\nhttps://github.com.evil.invalid/login/device\n`, /device page/i],
  ] as const) {
    const { started, signIns: all, ranAfter } = signIns(undefined, { promptMs: 10 })
    const failed = failureOf(all.start('gh'))
    const { child } = started[0]!
    child.stderr.write(transcript)
    const error = await failed
    assert.match(error.message, missing)
    assert.match(error.message, /try again|sign in again/i)
    assert.doesNotMatch(error.message, /AB12-CD34|secret|evil\.invalid/)
    assert.equal(child.killed, true)
    assert.deepEqual(ranAfter, [])
  }
})

test('gh exiting successfully before showing a device code cannot confirm an account or configure git', async () => {
  const { signIns: all, started, ranAfter } = signIns()
  const result = failureOf(all.start('gh'))
  await settled()
  started[0]!.child.end(0)
  const error = await result
  assert.match(error.message, /no sign-in code/i)
  assert.deepEqual(ranAfter.map(run => run.args), [])
})

test('once gh signs in, git is set to use that sign-in, and a failure there is said without undoing the sign-in', async () => {
  const signedIn = async (afterwards?: { stderr: string }) => {
    const { started, ranAfter, signIns: all } = signIns(undefined, { afterwards })
    const prompt = all.start('gh')
    await settled()
    const { child } = started[0]!
    child.stderr.write(clipboardNotice + openPage)
    const ended = all.wait('gh', (await prompt).attempt)
    assert.equal(ranAfter.length, 0, 'a prompt is not approval')
    child.end(0)
    return { end: await ended, ranAfter }
  }

  const done = await signedIn()
  assert.deepEqual(done.end, { signedIn: true, message: null })
  assert.deepEqual(
    done.ranAfter.map(({ file, args }) => [file, ...args]),
    [['/bin.invalid/gh', 'auth', 'setup-git', '--hostname', 'github.com']],
    "with the same gh, hobkin's own where it is the one found",
  )
  assert.equal(done.ranAfter[0]!.env.HOME, '/home.invalid')

  const failed = await signedIn({ stderr: 'failed to set up git credential helper: git: command not found\n' })
  assert.equal(failed.end.signedIn, true, 'the sign-in stands')
  assert.match(failed.end.message ?? '', /^Git could not be set to use this GitHub account\./)
  assert.match(failed.end.message ?? '', /git: command not found/)

  // A sign-in that did not go through sets nothing up.
  const { started, ranAfter, signIns: all } = signIns()
  void all.start('gh').catch(() => {})
  await settled()
  started[0]!.child.end(1)
  await settled()
  assert.deepEqual(ranAfter, [])
})

test("Claude Code: the window gets the page it prints for a browser that did not open, and the code pasted from it goes to Claude Code", async () => {
  const { started, signIns: all } = signIns()
  const prompt = all.start('claude')
  await settled()
  const { args, child } = started[0]!
  assert.deepEqual(args, ['auth', 'login', '--claudeai'])

  // What `claude auth login` prints without a terminal (Claude Code 2.1.332), its page in a terminal link.
  const page = 'https://claude.com/cai/oauth/authorize?code=true&client_id=x&state=abc'
  child.stdout.write("Opening browser to sign in…\nIf the browser didn't open, visit:\n")
  child.stdout.write(`\x1b]8;;${page}\x07${page}\x1b]8;;\x07\nPaste code here if prompted > `)
  const { attempt } = await prompt
  assert.deepEqual(await prompt, { attempt, name: 'claude', url: page, code: null, pastes: true })

  assert.throws(() => all.paste('claude', 'two\nlines', attempt), Unavailable)
  all.paste('claude', '  abc123#def456  ', attempt)
  assert.deepEqual(child.typed, ['abc123#def456\n'])
  assert.throws(() => all.paste('gh', 'abc', attempt), Unavailable, 'gh takes no code, and none is under way')

  const ended = all.wait('claude', attempt)
  child.stdout.write('Login successful.\n')
  child.end(0)
  assert.deepEqual(await ended, { signedIn: true, message: null })
})

test('a sign-in that ends, sends the user elsewhere or says nothing in time is refused safely', async () => {
  // It ends before it says what to do.
  const early = signIns()
  const failed = early.signIns.start('gh')
  await settled()
  early.started[0]!.child.stderr.write('error connecting to api.github.com\nDEBUG: private device response\n')
  early.started[0]!.child.end(1)
  const error = await failureOf(failed)
  assert.match(error.message, /could not reach GitHub.*connection/i)
  assert.doesNotMatch(error.message, /DEBUG|private/)
  assert.deepEqual(await early.signIns.wait('gh', 'unknown'), { signedIn: false, message: null })

  // A page off GitHub is not one the window opens.
  assert.equal(signInPage('Open this URL to continue in your web browser: https://github.com.evil.invalid/login', ['github.com']), null)
  assert.equal(signInPage('visit http://github.com/login/device', ['github.com']), null)
  assert.equal(signInPage('visit https://gist.github.com/x', ['github.com']), 'https://gist.github.com/x')

  // Silent for too long: stopped.
  const silent = signIns(undefined, { promptMs: 10 })
  const quiet = await failureOf(silent.signIns.start('claude'))
  assert.match(quiet.message, /did not say how to sign in/)
  assert.equal(silent.started[0]!.child.killed, true)

  // Not installed: nothing starts.
  const absent = signIns(() => null)
  assert.ok((await failureOf(absent.signIns.start('gh'))) instanceof Unavailable)
  assert.deepEqual(absent.started, [])
})

test('starting a sign-in again stops the one before, and the user who never finishes is stopped after a while', async () => {
  const { started, signIns: all } = signIns(undefined, { signInMs: 30 })
  void all.start('gh').catch(() => {})
  await settled()
  const again = all.start('gh')
  await settled()
  assert.equal(started[0]!.child.killed, true)

  started[1]!.child.stderr.write('! First copy your one-time code: WXYZ-1234\nOpen this URL to continue in your web browser: https://github.com/login/device\n')
  assert.equal((await again).code, 'WXYZ-1234')
  const end = await all.wait('gh', (await again).attempt)
  assert.equal(end.signedIn, false)
  assert.match(end.message ?? '', /waited 0 minutes for you, so it was stopped/)
  assert.doesNotMatch(end.message ?? '', /WXYZ-1234/, 'the spent code is not repeated')
})

test("through the host: a scripted host offers no press and refuses every one, and hobkin's own client tool cannot run them", async (t) => {
  const ran: string[] = []
  const host = await hostFor(t, { installPrograms: { gh: async () => (ran.push('gh'), { finished: true }) } })
  const client = await Client.connect(host)
  afterTest(t, () => client.close())

  const commands = [
    ['setup.install-program', { name: 'gh' }],
    ['setup.sign-in-program', { name: 'gh' }],
    ['setup.sign-in-program-code', { name: 'claude', code: 'abc', attempt: 'example' }],
    ['setup.sign-in-program-wait', { name: 'gh', attempt: 'example' }],
    ['setup.sign-in-program-cancel', { name: 'gh', attempt: 'example' }],
  ] as const
  for (const [name, args] of commands) {
    const refused = await client.command(name, args)
    assert.equal(!refused.ok && refused.error.code, 'unavailable', name)
    assert.match(!refused.ok ? refused.error.message : '', /scripted development host/, `${name} is the host's own refusal`)
  }
  assert.deepEqual(ran, [], 'nothing was installed')
  // Only the four programs reach the host at all.
  const unknown = await client.command('setup.install-program', { name: 'brew' } as never)
  assert.equal(!unknown.ok && unknown.error.code, 'invalid-arguments')

  const { COMMANDS } = await import('#shared/commands/registry.ts')
  for (const [name] of commands) assert.equal(COMMANDS[name].outside, true, name)
})
