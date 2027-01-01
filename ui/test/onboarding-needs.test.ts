import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement, useSyncExternalStore, type ReactNode } from 'react'
import { applyHostMessage, applyLink, initialHostState, type HostState } from '../src/lib/host/state.ts'
import { hexNeed, type ProgramSignIn, type ProgramSignInEnd, type SetupNeed } from '../../shared/protocol/setup.ts'
import { mountView, readViews, stillMotion } from './view-draws.ts'

const need = (over: Partial<SetupNeed> & Pick<SetupNeed, 'id' | 'name' | 'fix'>): SetupNeed => ({
  group: 'code',
  neededBy: 'Work and Change Review',
  found: false,
  version: null,
  problem: 'Not installed',
  ...over,
})

// A Mac missing git and gh, with Claude Code installed and signed out.
const GIT = need({ id: 'git', name: 'git', fix: { kind: 'install-program', name: 'git', says: "Installs Apple's Command Line Tools.", byHand: 'xcode-select --install' } })
const GH = need({ id: 'gh', name: 'GitHub CLI', fix: { kind: 'install-program', name: 'gh', says: "Installs GitHub's own gh.", byHand: 'https://cli.github.com' } })
const GH_OUT = need({ id: 'gh', name: 'GitHub CLI', problem: 'Not signed in', fix: { kind: 'sign-in-program', name: 'gh', says: 'Signs gh in.', byHand: 'gh auth login' } })
const CLAUDE_OUT = need({ id: 'claude', group: 'features', name: 'Claude Code', problem: 'Not signed in', fix: { kind: 'sign-in-program', name: 'claude', says: 'Signs Claude Code in.', byHand: 'claude auth login' } })

/** The buttons drawn, by their words, so the test presses them as a person does. */
let presses: Record<string, () => void> = {}
/** The paste field's own handlers, as the review drew it last. */
let field: { onChange?: (event: { target: { value: string } }) => void; onKeyDown?: (event: { key: string; preventDefault(): void }) => void } = {}
const opened: string[] = []

/** What the host answers, by command, and every command the review ran, with its arguments. */
let host: Record<string, (args: Record<string, unknown>) => unknown> = {}
const asked: string[] = []
let client = initialHostState
const listeners = new Set<() => void>()
function publish(next: HostState) {
  client = next
  for (const listener of listeners) listener()
}
function connect(hex: HostState['hex'], hexProgress?: HostState['hexProgress']) {
  publish(applyHostMessage(client, {
    type: 'hello', protocol: 1, home: '/fixture', model: 'live', viewState: null, models: null,
    signIn: { status: 'signed-in' }, owner: { state: 'live', limits: { images: 4, imageBytes: 1024 } }, hex, hexProgress,
  }))
}
function notify(state: NonNullable<HostState['hex']>, progress?: HostState['hexProgress']) {
  publish(applyHostMessage(client, { type: 'hex', state, progress }))
}

readViews({
  'motion/react': { motion: stillMotion },
  'features/onboarding/ConnectPanel.tsx': { ConnectPanel: () => null },
  'components/ui/button.tsx': {
    Button: ({ onClick, children, disabled }: { onClick: () => void; children: ReactNode; disabled?: boolean }) => {
      if (disabled) delete presses[String(children)]
      else presses[String(children)] = onClick
      return createElement('button', null, children)
    },
  },
  'components/ui/input.tsx': {
    Input: (props: typeof field) => {
      field = props
      return createElement('input')
    },
  },
  'lib/host/index.ts': {
    useHost: <T>(select: (state: HostState) => T) => useSyncExternalStore(
      listener => { listeners.add(listener); return () => listeners.delete(listener) },
      () => select(client),
    ),
    runCommand: async (name: string, args: Record<string, unknown> = {}) => {
      asked.push(Object.keys(args).length ? `${name} ${JSON.stringify(args)}` : name)
      const answer = host[name]
      if (!answer) throw Error(`Unexpected command: ${name}`)
      return answer(args)
    },
  },
  'lib/open-link.ts': { openAddress: (url: string) => opened.push(url) },
})
const { NeedsReview } = await import('../src/features/onboarding/NeedsReview.tsx')

const settled = () => new Promise((resolve) => setImmediate(resolve))

const GH_IN: SetupNeed = { ...GH_OUT, found: true, problem: null, fix: null }
const GH_PROMPT: ProgramSignIn = { attempt: 'login', name: 'gh', code: 'AB12-CD34', pastes: false, url: 'https://github.com/login/device' }
const GH_CHECK = 'setup.needs {"only":"gh"}'

test('first setup offers GitHub separately from git and can continue without installing anything', async () => {
  const { view, text } = await review(() => [GIT, GH], {}, true)
  try {
    assert.match(text(), /git/)
    assert.match(text(), /GitHub CLI/)
    assert.ok(presses.Install && presses['Install & sign in'])
    assert.deepEqual(asked, ['setup.needs'])
  } finally { await view.unmount() }
})

test('first setup takes a fresh Mac through GitHub approval and holds Go on until the account check finishes', async () => {
  const { NeedsPanel } = await import('../src/features/onboarding/NeedsPanel.tsx')
  const login = Promise.withResolvers<ProgramSignInEnd>()
  const verification = Promise.withResolvers<{ needs: SetupNeed[] }>()
  const busy: boolean[] = []
  asked.length = opened.length = 0
  presses = {}
  let continued = false
  let installed = false
  let verifying = false
  host = {
    'setup.needs': ({ only }) => {
      if (only !== 'gh') return { needs: [GIT, GH] }
      assert.ok(installed)
      return verifying ? verification.promise : { needs: [GH_OUT] }
    },
    'setup.install-program': () => { installed = true; return { finished: true } },
    'setup.sign-in-program': () => GH_PROMPT,
    'setup.sign-in-program-wait': () => login.promise,
  }
  const view = await mountView(() => createElement(NeedsPanel, {
    top: 50, still: true, onDone: () => { continued = true }, onBusy: value => busy.push(value),
  }))
  const text = () => String(view.container.textContent)
  try {
    assert.ok(presses['Go on'])
    assert.deepEqual(asked, ['setup.needs'])
    assert.ok(presses['Install & sign in'])
    await view.change(presses['Install & sign in'])
    assert.deepEqual(asked, ['setup.needs', 'setup.install-program {"name":"gh"}', GH_CHECK,
      'setup.sign-in-program {"name":"gh"}', 'setup.sign-in-program-wait {"name":"gh","attempt":"login"}'])
    assert.deepEqual(busy, [true])
    assert.equal(presses['Go on'], undefined)
    assert.match(text(), /AB12-CD34/)
    assert.deepEqual(opened, [])
    await view.change(presses['Open GitHub']!)
    assert.deepEqual(opened, [GH_PROMPT.url])
    verifying = true
    await view.change(() => login.resolve({ signedIn: true, message: null }))
    assert.equal(presses['Go on'], undefined)
    assert.doesNotMatch(text(), /Signed in to GitHub|AB12-CD34/)
    assert.match(text(), /Checking GitHub/)
    await view.change(() => verification.resolve({ needs: [GH_IN] }))
    assert.match(text(), /Signed in to GitHub/)
    assert.ok(presses.Install, 'the git installer is still available')
    assert.deepEqual(asked.slice(5), [GH_CHECK])
    assert.deepEqual(busy, [true, false])
    await view.change(presses['Go on']!)
    assert.ok(continued)
  } finally { await view.unmount() }
})

test('GitHub setup distinguishes an installed CLI from a missing code and retries without reinstalling', async () => {
  const starting = Promise.withResolvers<ProgramSignIn>()
  const login = Promise.withResolvers<ProgramSignInEnd>()
  const failure = 'GitHub CLI did not respond in time. Check your connection to github.com and try again.'
  let gh = GH
  let attempts = 0
  const { view, text, press } = await review(() => [gh], {
    'setup.install-program': () => { gh = { ...GH_OUT, version: '2.105.0' }; return { finished: true } },
    'setup.sign-in-program': () => ++attempts === 1 ? starting.promise : GH_PROMPT,
    'setup.sign-in-program-wait': () => login.promise,
  }, true)
  try {
    await press('Install & sign in')
    assert.match(text(), /2\.105\.0.*Installed.*code/i)
    assert.equal(presses['Sign in'], undefined)
    await view.change(() => starting.reject(Error(failure)))
    assert.equal(view.container.querySelector('[role="alert"]')?.textContent, failure)
    assert.match(text(), /Installed.*Not signed in/)
    assert.doesNotMatch(text(), /gh auth login/)
    await press('Retry sign-in')
    assert.equal(view.container.querySelector('[role="alert"]'), null)
    assert.ok(presses['Open GitHub'])
    gh = GH_IN
    await view.change(() => login.resolve({ signedIn: true, message: null }))
    assert.match(text(), /Signed in to GitHub/)
    assert.equal(attempts, 2)
    assert.equal(asked.filter(name => name.startsWith('setup.install-program')).length, 1)
  } finally { await view.unmount() }
})

test('setup uses an existing GitHub account after installation and never starts sign-in on an uncertain check', async () => {
  for (const account of [GH_IN, { ...GH_OUT, problem: 'Could not verify', fix: null }]) {
    let installed = false
    const { view, press, text } = await review(() => installed ? [account] : [GH], {
      'setup.install-program': () => { installed = true; return { finished: true } },
    }, true)
    try {
      await press('Install & sign in')
      assert.deepEqual(asked, ['setup.needs', 'setup.install-program {"name":"gh"}', GH_CHECK])
      assert.equal(text().includes('Signed in to GitHub'), account.found)
      assert.ok(presses['Look again'], 'the early return releases the review')
    } finally { await view.unmount() }
  }
})

test('rechecking a connected account clears stale confirmation and recovers without another install', async () => {
  let count = 0
  const { view, press, text } = await review(() => {
    if (++count === 2) throw Error('connection lost')
    return [GH_IN, GIT]
  }, {}, true)
  try {
    assert.match(text(), /Signed in to GitHub/)
    await press('Look again')
    assert.doesNotMatch(text(), /Signed in to GitHub/)
    assert.match(text(), /connection lost/)
    assert.ok(presses.Install, 'the separate git row is still usable')
    await press('Look again')
    assert.match(text(), /Signed in to GitHub/)
    assert.deepEqual(asked, ['setup.needs', 'setup.needs', 'setup.needs'])
  } finally { await view.unmount() }
})

test('disconnecting during installation never carries GitHub sign-in over to a new session', async () => {
  const install = Promise.withResolvers<{ finished: boolean }>()
  connect('missing')
  const { view, press, text } = await review(() => [GH], {
    'setup.install-program': () => install.promise,
  }, true)
  try {
    await press('Install & sign in')
    await view.change(() => publish(applyLink(client, 'lost')))
    await view.change(() => connect('missing'))
    await view.change(() => install.resolve({ finished: true }))
    assert.deepEqual(asked, ['setup.needs', 'setup.install-program {"name":"gh"}', 'setup.needs'])
    assert.match(text(), /GitHub CLI/)
    assert.ok(presses['Install & sign in'])
  } finally { await view.unmount(); client = initialHostState }
})

test('an installed CLI cannot pass on a successful sign-in message alone; setup offers another try without reinstalling', async () => {
  const { view, press, text } = await review(() => [GH_OUT], {
    'setup.sign-in-program': () => GH_PROMPT,
    'setup.sign-in-program-wait': () => ({ signedIn: true, message: null }),
  }, true)
  try {
    await press('Sign in')
    assert.doesNotMatch(text(), /Signed in to GitHub/)
    assert.ok(presses['Sign in'])
    assert.deepEqual(asked, ['setup.needs', 'setup.sign-in-program {"name":"gh"}',
      'setup.sign-in-program-wait {"name":"gh","attempt":"login"}', GH_CHECK])
  } finally { await view.unmount() }
})

test('cancelling a GitHub sign-in in setup releases the story and ignores its late completion', async () => {
  const login = Promise.withResolvers<ProgramSignInEnd>()
  const { view, press, text } = await review(() => [GH_OUT], {
    'setup.sign-in-program': () => GH_PROMPT,
    'setup.sign-in-program-wait': () => login.promise,
    'setup.sign-in-program-cancel': () => ({ ok: true }),
  }, true)
  try {
    await press('Sign in')
    await press('Cancel')
    await view.change(() => login.resolve({ signedIn: true, message: null }))
    assert.doesNotMatch(text(), /Signed in to GitHub|AB12-CD34/)
    assert.ok(presses['Sign in'])
    assert.deepEqual(asked.slice(3), ['setup.sign-in-program-cancel {"name":"gh","attempt":"login"}', GH_CHECK])
  } finally { await view.unmount() }
})

test('leaving setup during the post-install check cannot start a sign-in later', async () => {
  const checking = Promise.withResolvers<{ needs: SetupNeed[] }>()
  const { view, press } = await review(() => [], {
    'setup.needs': ({ only }) => only ? checking.promise : { needs: [GH] },
    'setup.install-program': () => ({ finished: true }),
  }, true)
  try { await press('Install & sign in') } finally { await view.unmount() }
  checking.resolve({ needs: [GH_OUT] })
  await settled()
  assert.deepEqual(asked, ['setup.needs', 'setup.install-program {"name":"gh"}', GH_CHECK])
})

async function review(needs: () => SetupNeed[], answers: typeof host, onboarding = false, only?: 'gh') {
  presses = {}
  field = {}
  asked.length = 0
  opened.length = 0
  host = { 'setup.needs': () => ({ needs: needs() }), ...answers }
  const view = await mountView(() => createElement(NeedsReview, { onboarding, only, onSignIn() {} }))
  await view.change(settled)
  return {
    view,
    text: () => String(view.container.textContent),
    press: async (words: string) => {
      const button = presses[words]
      assert.ok(button, `a button says ${words}: ${Object.keys(presses).join(', ')}`)
      presses = {}
      await view.change(async () => {
        button()
        await settled()
        await settled()
      })
    },
  }
}

test('Go on leaves Hex alone, whether skipped, already installed or still downloading', async () => {
  const { NeedsPanel } = await import('../src/features/onboarding/NeedsPanel.tsx')
  for (const state of ['missing', 'ready', 'installing', 'failed'] as const) {
    asked.length = 0
    presses = {}
    connect(state)
    let continued = false
    host = { 'setup.needs': () => ({ needs: [GIT, hexNeed(state)] }) }
    const view = await mountView(() => createElement(NeedsPanel, {
      top: 50, still: true, onDone: () => { continued = true }, onBusy: () => assert.fail('no install requested'),
    }))
    try {
      assert.equal(Boolean(presses['Install Hex']), state === 'missing')
      assert.equal(Boolean(presses.Retry), state === 'failed')
      assert.ok(presses['Go on'])
      await view.change(presses['Go on'])
      assert.equal(continued, true)
      assert.deepEqual(asked, ['setup.needs'])
    } finally { await view.unmount(); client = initialHostState }
  }
})

test('setup offers Hex without starting it; the button alone installs and the row updates without rechecking every program', async () => {
  connect('missing')
  const { view, press, text } = await review(() => [hexNeed('missing')], {
    'setup.install-hex': () => { notify('installing'); return { started: true } },
  }, true)
  try {
    assert.deepEqual(asked, ['setup.needs'])
    assert.ok(presses['Install Hex'])
    await press('Install Hex')
    await view.change(() => notify('installing', 37))
    assert.match(text(), /37%/)
    assert.equal(presses['Install Hex'], undefined)
    await view.change(() => notify('installing', 'verifying'))
    assert.match(text(), /Verifying/)
    await view.change(() => notify('ready'))
    assert.equal(client.hexProgress, undefined)
    assert.match(text(), /Ready/)
    assert.deepEqual(asked, ['setup.needs', 'setup.install-hex'])
  } finally { await view.unmount(); client = initialHostState }
})

test('opening the Mac review mid-download uses the percentage in the handshake and forgets it on disconnect', async () => {
  connect('installing', 62)
  const { view, text } = await review(() => [hexNeed('missing')], {}, true)
  try {
    assert.match(text(), /62%/)
    await view.change(() => publish(applyLink(client, 'lost')))
    assert.equal(client.hexProgress, undefined)
    assert.equal(asked.length, 1, 'the review does not poll during download')
  } finally { await view.unmount(); client = initialHostState }
})

test('Settings can install after skipping setup, shows failure and retries on a press only, then forgets a disconnected Mac', async () => {
  const { HexDictation } = await import('../src/features/settings/HexDictation.tsx')
  asked.length = 0
  presses = {}
  connect('unchecked')
  host = {
    'setup.hex-status': () => { notify('missing'); return 'missing' },
    'setup.install-hex': () => { notify('installing'); return { started: true } },
  }
  const view = await mountView(() => createElement(HexDictation))
  const press = async (label: string) => {
    const click = presses[label]
    assert.ok(click, label)
    presses = {}
    await view.change(() => click())
  }
  try {
    assert.deepEqual(asked, ['setup.hex-status'])
    assert.match(view.container.textContent, /933 MB/)
    await press('Install Hex')
    await view.change(() => notify('installing', 74))
    assert.match(view.container.textContent, /74%/)
    await view.change(() => notify('failed'))
    assert.equal(client.hexProgress, undefined)
    assert.deepEqual(asked, ['setup.hex-status', 'setup.install-hex'])
    await press('Retry')
    await view.change(() => notify('installing', 0))
    assert.match(view.container.textContent, /0%/)
    await view.change(() => notify('ready'))
    assert.match(view.container.textContent, /Ready/)
    assert.equal(presses['Install Hex'], undefined)
    assert.deepEqual(asked, ['setup.hex-status', 'setup.install-hex', 'setup.install-hex'])
    await view.change(() => publish(applyLink(client, 'lost')))
    assert.equal(view.container.textContent, '')
    await view.change(() => connect(undefined))
    assert.equal(view.container.textContent, '')
    assert.equal(asked.length, 3)
  } finally { await view.unmount(); client = initialHostState }
})

test('Check this Mac also keeps GitHub setup in the window after a failed install', async () => {
  const { view, text, press } = await review(() => [GH], {
    'setup.install-program': () => { throw Error('Nothing could be downloaded from GitHub, so nothing was installed.') },
  })
  try {
    assert.match(text(), /Installs GitHub's own gh\./, 'the row says what the press installs')
    await press('Install & sign in')
    assert.deepEqual(asked, ['setup.needs', 'setup.install-program {"name":"gh"}', GH_CHECK])
    assert.match(text(), /nothing was installed/)
    assert.ok(presses['Install & sign in'])
  } finally { await view.unmount() }
})

test("git's press opens Apple's installer, and the row says to come back and press Look again", async () => {
  const { view, text, press } = await review(() => [GIT], { 'setup.install-program': () => ({ finished: false }) })
  await press('Install')
  assert.deepEqual(asked, ['setup.needs', 'setup.install-program {"name":"git"}', 'setup.needs'])
  assert.match(text(), /Apple's installer is open/)
  assert.match(text(), /press Look again/)
  await view.unmount()
})

test("gh's sign-in shows its one-time code, opens GitHub from a button, and reads the Mac again once it is done", async () => {
  let signedIn = false
  let end: (value: ProgramSignInEnd) => void = () => {}
  const prompt: ProgramSignIn = { attempt: 'first', name: 'gh', url: 'https://github.com/login/device', code: 'AB12-CD34', pastes: false }
  const { view, text, press } = await review(() => (signedIn ? [{ ...GH_OUT, found: true, problem: null, fix: null }] : [GH_OUT]), {
    'setup.sign-in-program': () => prompt,
    'setup.sign-in-program-wait': () => new Promise((resolve) => (end = resolve)),
  })

  await press('Sign in')
  assert.match(text(), /AB12-CD34/)
  assert.deepEqual(opened, [], 'nothing opens by itself')
  await press('Open GitHub')
  assert.deepEqual(opened, ['https://github.com/login/device'])

  signedIn = true
  await view.change(async () => {
    end({ signedIn: true, message: null })
    await settled()
  })
  assert.deepEqual(asked.filter(line => line.startsWith('setup.needs')), ['setup.needs', GH_CHECK])
  assert.doesNotMatch(text(), /AB12-CD34/)
  await view.unmount()
})

test('opening GitHub setup only checks, installing never signs in, and the checked account can return to the review', async () => {
  let gh = GH
  let finish: (value: ProgramSignInEnd) => void = () => {}
  const { view, press, text } = await review(() => [gh], {
    'setup.install-program': () => { gh = GH_OUT; return { finished: true } },
    'setup.sign-in-program': () => ({ name: 'gh', attempt: 'login', code: 'AB12-CD34', pastes: false, url: 'https://github.com/login/device' }),
    'setup.sign-in-program-wait': () => new Promise(resolve => { finish = resolve }),
  }, false, 'gh')
  const check = 'setup.needs {"only":"gh"}'
  try {
    assert.deepEqual(asked, [check])
    await press('Install')
    assert.deepEqual(asked, [check, 'setup.install-program {"name":"gh"}', check])
    await press('Sign in')
    assert.match(text(), /AB12-CD34/)
    assert.deepEqual(opened, [])
    gh = { ...GH_OUT, found: true, problem: null, fix: null }
    await view.change(async () => { finish({ signedIn: true, message: null }); await settled() })
    assert.match(text(), /Signed in to GitHub/)
    assert.deepEqual(asked.slice(3), [
      'setup.sign-in-program {"name":"gh"}', 'setup.sign-in-program-wait {"name":"gh","attempt":"login"}', check,
    ])
  } finally { await view.unmount() }
})

test('GitHub setup never keeps a stale remedy or assumes a successful sign-in when the next check fails', async () => {
  let reads = 0
  const { view, press, text } = await review(() => {
    if (++reads === 2) throw Error('Lost connection')
    return [GH_OUT]
  }, {
    'setup.sign-in-program': () => ({ name: 'gh', attempt: 'check', code: 'AB12-CD34', pastes: false, url: 'https://github.com/login/device' }),
    'setup.sign-in-program-wait': () => ({ signedIn: true, message: null }),
  }, false, 'gh')
  try {
    await press('Sign in')
    assert.match(text(), /Lost connection/)
    assert.doesNotMatch(text(), /Signed in to GitHub/)
    assert.equal(presses['Sign in'], undefined)
    await press('Look again')
    assert.ok(presses['Sign in'])
    assert.equal(asked.filter(line => line.startsWith('setup.sign-in-program ')).length, 1)
  } finally { await view.unmount() }
})

test('Cancel targets only the displayed sign-in', async () => {
  const { view, press } = await review(() => [GH_OUT], {
    'setup.sign-in-program': () => ({ attempt: 'one', name: 'gh', url: 'https://github.com/login/device', code: 'AB12-CD34', pastes: false }),
    'setup.sign-in-program-wait': () => new Promise(() => {}),
    'setup.sign-in-program-cancel': () => ({ ok: true }),
  })
  try {
    await press('Sign in')
    await press('Cancel')
    assert.ok(asked.includes('setup.sign-in-program-cancel {"name":"gh","attempt":"one"}'))
  } finally { await view.unmount() }
})

test("Claude Code's sign-in takes the code its page shows, and a sign-in that fails offers the line to copy", async () => {
  let end: (value: ProgramSignInEnd) => void = () => {}
  const { view, text, press } = await review(() => [CLAUDE_OUT], {
    'setup.sign-in-program': () => ({ attempt: 'second', name: 'claude', url: 'https://claude.ai/oauth/authorize?abc', code: null, pastes: true }),
    'setup.sign-in-program-code': () => ({ ok: true }),
    'setup.sign-in-program-wait': () => new Promise((resolve) => (end = resolve)),
  })

  await press('Sign in')
  await press('Open page')
  assert.deepEqual(opened, ['https://claude.ai/oauth/authorize?abc'])
  await view.change(async () => {
    field.onChange!({ target: { value: 'abc123#def456' } })
    await settled()
  })
  await view.change(async () => {
    field.onKeyDown!({ key: 'Enter', preventDefault() {} })
    await settled()
  })
  assert.ok(asked.includes('setup.sign-in-program-code {"name":"claude","attempt":"second","code":"abc123#def456"}'))

  await view.change(async () => {
    end({ signedIn: false, message: "Claude Code did not sign in.\nThat code wasn't accepted." })
    await settled()
  })
  assert.match(text(), /wasn't accepted/)
  assert.match(text(), /claude auth login/, 'the line to copy after the failure')
  await view.unmount()
})

test('a gh sign-in that went through but could not set git up says so, and offers no line to copy', async () => {
  let end: (value: ProgramSignInEnd) => void = () => {}
  const { view, text, press } = await review(() => [GH_OUT], {
    'setup.sign-in-program': () => ({ attempt: 'third', name: 'gh', url: 'https://github.com/login/device', code: 'AB12-CD34', pastes: false }),
    'setup.sign-in-program-wait': () => new Promise((resolve) => (end = resolve)),
  })

  await press('Sign in')
  await view.change(async () => {
    end({ signedIn: true, message: 'Git could not be set to use this GitHub account.\ngit: command not found' })
    await settled()
  })
  assert.match(text(), /Git could not be set to use this GitHub account/)
  assert.doesNotMatch(text(), /gh auth login/, 'the sign-in stands, so there is nothing to copy for it')
  await view.unmount()
})
