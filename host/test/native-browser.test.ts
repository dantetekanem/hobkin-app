import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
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

test('Claude Code and Antigravity directions omit Hobkin Browser instructions unless native browser is enabled', () => {
  let native = false
  const claude = claudeDirections((purpose) => `Work ${purpose}.`, () => 'Background.', () => '', () => native)
  const agy = antigravityDirections((purpose) => `Work ${purpose}.`, () => 'Background.', () => '', () => '', () => native)

  assert.doesNotMatch(claude(undefined), /browser_run|hobkin browser/)
  assert.match(claude(undefined), /Claude in Chrome/)
  assert.doesNotMatch(agy(undefined), /browser_run|hobkin browser/)
  assert.match(agy(undefined), /default tooling/)
  assert.doesNotMatch(withAntigravityDirections('Own directions.'), /browser_run|hobkin browser/)

  native = true
  assert.match(claude(undefined), /browser_run/)
  assert.match(claude(undefined), /hobkin browser/)
  assert.match(agy(undefined), /browser_run/)
  assert.match(agy(undefined), /hobkin browser/)
  assert.match(withAntigravityDirections('Own directions.', '', '', true), /browser_run/)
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
