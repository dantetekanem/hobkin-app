import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { backgroundDirections, workDirections } from 'hobkin/src/cli/harnesses.mjs'
import { COMMANDS, checkArguments } from '../../shared/commands/registry.ts'
import { antigravityDirections, withAntigravityDirections } from '../src/antigravity/directions.ts'
import { claudeDirections } from '../src/claude-code/directions.ts'
import { buildVoiceSystemInstruction, executeVoiceTool, voiceToolDeclarations, type VoiceHostSeat } from '../src/voice/tools.ts'
import { afterTest, Client, hostFor } from './support.ts'

test('native-browser commands stay user-only and validate boolean payloads', () => {
  assert.equal((COMMANDS['native-browser.read'] as { hobkin?: boolean }).hobkin, true)
  assert.notEqual((COMMANDS['native-browser.set'] as { hobkin?: boolean }).hobkin, true)
  assert.equal(checkArguments('native-browser.set', {}).ok, false)
  assert.equal(checkArguments('native-browser.set', { on: 'yes' }).ok, false)
  assert.equal(checkArguments('native-browser.set', { on: true }).ok, true)
  assert.equal(checkArguments('native-browser.set', { on: false }).ok, true)
})

function assertDefaultBrowserOpenException(text: string, label: string) {
  assert.match(text, /`http:\/\/` or `https:\/\/` page in their default browser/, `${label} scopes the exception to HTTP(S) pages in the default browser`)
  assert.match(text, /OS URL opener \(such as `open` on macOS\) without requiring browser automation permission/, `${label} allows opening via the OS URL opener without automation permission`)
  assert.match(text, /opening a page alone grants no permission to inspect, read, sign in to, or interact with it/i, `${label} limits opening alone to no inspection, sign-in, or interaction`)
  assert.match(text, /never bypasses (?:those|automation blocks, private-access, sign-in, or consent|private-access, sign-in, consent, or anti-automation) rules/, `${label} preserves private-access, sign-in, consent, and anti-bypass rules`)
  assert.doesNotMatch(text, /switch browsers\./, `${label} removes unqualified prohibition on switching browsers`)
}

test('Claude Code and Antigravity directions omit Hobkin Browser instructions unless native browser is enabled and preserve the default-browser open exception', () => {
  let native = false
  const claude = claudeDirections((purpose, build) => workDirections(purpose, { ...build, nativeBrowser: native }), () => backgroundDirections({ nativeBrowser: native }), () => '', () => native)
  const agy = antigravityDirections((purpose, build) => workDirections(purpose, { ...build, nativeBrowser: native }), () => backgroundDirections({ nativeBrowser: native }), () => '', () => '', () => native)

  const claudeOff = claude(undefined)
  const claudeWorkOff = claude('work-do', { buildParts: ['order', 'item'] })
  const agyOff = agy(undefined)
  const agyWorkOff = agy('work-do', { buildParts: ['order', 'item'] })
  const agyOwnOff = withAntigravityDirections('Own directions.')
  assert.doesNotMatch(claudeOff, /browser_run|hobkin browser/)
  assert.match(claudeOff, /Claude in Chrome/)
  assert.match(claudeOff, /private-access, sign-in, consent, and anti-automation rules/)
  assertDefaultBrowserOpenException(claudeOff, 'claude:default')
  assertDefaultBrowserOpenException(claudeWorkOff, 'claude-work:default')
  assert.doesNotMatch(agyOff, /browser_run|hobkin browser/)
  assert.match(agyOff, /default tooling/)
  assert.match(agyOff, /do not use another tool to get past it/)
  assertDefaultBrowserOpenException(agyOff, 'antigravity:default')
  assertDefaultBrowserOpenException(agyWorkOff, 'antigravity-work:default')
  assert.doesNotMatch(agyOwnOff, /browser_run|hobkin browser/)
  assertDefaultBrowserOpenException(agyOwnOff, 'antigravity-own:default')

  native = true
  const claudeOn = claude(undefined)
  const claudeWorkOn = claude('work-do', { buildParts: ['order', 'item'] })
  const agyOn = agy(undefined)
  const agyWorkOn = agy('work-do', { buildParts: ['order', 'item'] })
  // The note names what differs here and leaves the rules to the directions it stands before, which always hold them.
  const agyOwnOn = withAntigravityDirections(backgroundDirections({ nativeBrowser: true }), '', '', true)
  assert.match(claudeOn, /browser_run/)
  assert.match(claudeOn, /hobkin browser/)
  assert.match(claudeOn, /switch browsers for automation/)
  assert.match(claudeOn, /do not retry through another tool/)
  assertDefaultBrowserOpenException(claudeOn, 'claude:native')
  assertDefaultBrowserOpenException(claudeWorkOn, 'claude-work:native')
  assert.match(agyOn, /browser_run/)
  assert.match(agyOn, /hobkin browser/)
  assert.match(agyOn, /switch browsers for automation/)
  assert.match(agyOn, /do not use another tool to get past it/)
  assertDefaultBrowserOpenException(agyOn, 'antigravity:native')
  assertDefaultBrowserOpenException(agyWorkOn, 'antigravity-work:native')
  assert.match(agyOwnOn, /browser_run/)
  assertDefaultBrowserOpenException(agyOwnOn, 'antigravity-own:native')
})

test('Voice Mode hides browser_control and falls back to the system browser when native browser is off', async () => {
  const offTools = voiceToolDeclarations(false)
  assert.equal(offTools.some((tool) => tool.name === 'browser_control'), false)
  assert.match(offTools.find((tool) => tool.name === 'open_url')?.description ?? '', /default browser/i)

  const onTools = voiceToolDeclarations(true)
  assert.equal(onTools.some((tool) => tool.name === 'browser_control'), true)

  const offInstruction = buildVoiceSystemInstruction(undefined, undefined, undefined, undefined, { nativeBrowser: false })
  assert.doesNotMatch(offInstruction, /browser_control/)
  assert.match(offInstruction, /Native Hobkin browser is turned off/)

  const onInstruction = buildVoiceSystemInstruction(undefined, undefined, undefined, undefined, { nativeBrowser: true })
  assert.match(onInstruction, /browser_control/)

  const openedExternal: string[] = []
  let browserRunCalls = 0
  const seat: VoiceHostSeat = {
    dataRoot: () => '/tmp',
    openScreen: () => {},
    listHobkins: async () => [],
    readHobkin: async () => ({ hobkin: { id: 'a', title: 'A', state: 'waiting', cwd: '/', turns: 0 }, turns: [] }),
    startHobkin: async () => ({ id: 'a' }),
    sayHobkin: async () => ({}),
    endHobkin: async () => ({}),
    listRuns: () => [],
    stopRun: async () => ({}),
    sayRun: async () => ({}),
    nativeBrowserEnabled: () => false,
    browserRun: async () => {
      browserRunCalls += 1
      return { ok: true, text: 'opened' }
    },
    openExternalUrl: (url) => {
      openedExternal.push(url)
    },
  }

  const opened = await executeVoiceTool(seat, 'open_url', { url: 'https://example.org' })
  assert.equal(browserRunCalls, 0, 'native Canvas browser must not be called when opted out')
  assert.deepEqual(openedExternal, ['https://example.org/'])
  assert.equal((opened.output as { openedIn?: string }).openedIn, 'system_browser')

  await assert.rejects(
    () => executeVoiceTool(seat, 'browser_control', { action: 'read' }),
    /Use native Hobkin browser/,
  )
})

test('a running host defaults native browser to off, refuses /browser/run until opted in, and syncs with integrations.setRunning', { timeout: 30000 }, async (t) => {
  const host = await hostFor(t)
  const client = await Client.connect(host)
  afterTest(t, () => client.close())
  await client.live()

  const catalogOf = () => {
    for (let i = client.received.length - 1; i >= 0; i -= 1) {
      const message = client.received[i]
      if (message?.type === 'state' && message.integrationCatalog) return message.integrationCatalog
    }
    return []
  }

  assert.deepEqual(await client.run('native-browser.read'), { on: false })
  assert.equal(catalogOf().find((entry) => entry.id === 'browser')?.running, false)

  const cliOff = await fetch(`http://127.0.0.1:${host.port}/browser/run`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${host.token}` },
    body: JSON.stringify({ input: { do: 'help' } }),
  })
  assert.equal(cliOff.status, 503)
  assert.match(((await cliOff.json()) as { error?: string }).error ?? '', /Use native Hobkin browser/)

  // Opting in activates the browser integration, persists to config.json, and enables /browser/run.
  assert.deepEqual(await client.run('native-browser.set', { on: true }), { on: true })
  await client.until(() => catalogOf().find((entry) => entry.id === 'browser')?.running === true, 'browser integration running')
  assert.equal(JSON.parse(readFileSync(join(host.root, 'config.json'), 'utf8')).nativeBrowser.enabled, true)

  const cliOn = await fetch(`http://127.0.0.1:${host.port}/browser/run`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${host.token}` },
    body: JSON.stringify({ input: { do: 'help' } }),
  })
  assert.equal(cliOn.status, 200)
  const helpBody = (await cliOn.json()) as { ok: boolean; text: string }
  assert.equal(helpBody.ok, true)
  assert.match(helpBody.text, /^# The browser tool/)

  // Pausing the browser integration from Integrations keeps native-browser.read in sync.
  await client.run('integrations.setRunning', { id: 'browser', running: false })
  assert.deepEqual(await client.run('native-browser.read'), { on: false })
  assert.equal(JSON.parse(readFileSync(join(host.root, 'config.json'), 'utf8')).nativeBrowser.enabled, false)
})
