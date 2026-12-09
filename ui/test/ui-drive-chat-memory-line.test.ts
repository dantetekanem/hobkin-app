import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { DEV_UI_ORIGIN } from '../../host/src/access.ts'
import { afterTest, Client, hostFor, temporaryDirectory } from '../../host/test/support.ts'
import { HostConnection, type SocketLike } from '../src/lib/host/connection.ts'
import { applyHostMessage, applyLink, initialHostState, isLive } from '../src/lib/host/state.ts'
import { mountedPage } from './mounted-page-fixture.ts'
import type { ChatWindowReceipt } from 'hobkin/src/cli/chat-window-contract.mjs'
import type { ChatMessage } from '#shared/protocol/snapshot.ts'

const cli = fileURLToPath(new URL('../../packages/hobkin/src/cli/main.mjs', import.meta.url))
const MAIN = 'main:main'

test('CLI chat memory line points out only an exact public mounted See or Undo, without acting', { timeout: 30000 }, async t => {
  const home = temporaryDirectory(t)
  let modelCalls = 0, clicks = 0
  const host = await hostFor(t, { root: home, keychain: false, integrationFolder: [], scripted: { reply: () => { modelCalls++; return { text: 'unexpected' } } } })
  const client = await Client.connect(host); afterTest(t, () => client.close()); await client.live()
  const beforeMessages = client.view.messages.slice(), beforeTurns = client.view.turns.slice()
  const page = mountedPage()
  for (const [key, value] of [['MutationObserver', page.Observer], ['location', { search: '' }]] as const) {
    const prior = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { configurable: true, value })
    afterTest(t, () => { if (prior) Object.defineProperty(globalThis, key, prior); else Reflect.deleteProperty(globalThis, key) })
  }
  const { createMountedUiDrive } = await import('../src/app/ui-drive-window.ts')
  const { useView } = await import('../src/app/view-store.ts')
  const { useSetup } = await import('../src/features/onboarding/store.ts'), { useTour } = await import('../src/features/tour/store.ts'), { useVoice } = await import('../src/features/voice/store.ts')
  const { hostStore } = await import('../src/lib/host/client.ts')
  const { memoryLineOffers } = await import('../src/features/memory/memory-line-offer.ts')
  const { memoryStore } = await import('../src/features/memory/use-memories.ts')
  const old = [useView.getState(), useSetup.getState(), useTour.getState(), useVoice.getState(), hostStore.getState()] as const
  afterTest(t, () => { useView.setState(old[0], true); useSetup.setState(old[1], true); useTour.setState(old[2], true); useVoice.setState(old[3], true); hostStore.setState(old[4], true) })
  useView.setState({ screen: 'home', veil: null, spotlight: false, trail: [] }); useSetup.setState({ open: false }); useTour.setState({ open: false }); useVoice.setState({ open: false })
  page.mark('main-input', 'textbox', { 'data-chat-draft-target': MAIN, 'data-chat-draft-writable': 'true' })
  const transcript = page.mark('transcript', 'log', { 'data-chat-transcript-target': MAIN })
  const stamp = 'fixture-stamp-1'
  function notice(id: string, change: string, isPublic = true): ChatMessage {
    return { id, role: 'notice', content: 'private fixture text', memory: { name: isPublic ? 'fixture-memory-name' : 'fixture-secret-name', change, did: 'added', ...(isPublic ? { windowOffer: stamp } : {}) } }
  }
  const firstNote = notice('notice:first', 'fixture-change-1'), secondNote = notice('notice:second', 'fixture-change-2')
  const secretNote = notice('notice:private', 'fixture-change-3', false)
  const line = (note: ChatMessage) => {
    const { id } = note
    const row = page.mark(`row-${id}`, 'listitem', { 'data-chat-message-target': MAIN, 'data-chat-message-id': id, 'data-chat-memory-row': '' })
    row.parentElement = transcript
    const see = page.element({ chatMemoryOffer: '' }), undo = page.element({ chatMemoryOffer: '' })
    for (const button of [see, undo]) {
      button.parentElement = row
      Object.assign(button, { click: () => { clicks++ } })
    }
    row.querySelectorAll = selector => [see, undo].filter(button => selector.includes('[data-chat-memory-offer]') && button.matches('[data-chat-memory-offer]'))
    for (const [button, kind] of [[see, 'memory-see'], [undo, 'memory-undo']] as const) {
      // Simulate the exact mounted React offers, including a malicious/stale registration on a
      // private note: the mounted public adapter must still consult its authoritative snapshot.
      memoryLineOffers.set(button as unknown as Element, { kind, message: id, change: note.memory!.change, stamp, current: () => true })
    }
    return { row, see, undo }
  }
  const first = line(firstNote), second = line(secondNote), privateLine = line(secretNote)
  let state = initialHostState, ready!: () => void
  const live = new Promise<void>(resolve => { ready = resolve })
  const check = () => { if (isLive(state) && state.snapshotReady && state.snapshot.connection === 'connected') ready() }
  const connection = new HostConnection({ discover: async () => ({ url: host.url, token: host.token }), createSocket: url => new WebSocket(url, { headers: { origin: DEV_UI_ORIGIN } } as unknown as string[]) as unknown as SocketLike, onMessage: m => { state = applyHostMessage(state, m); check() }, onLink: l => { state = applyLink(state, l); check() }, createUiDrive: () => createMountedUiDrive(page.document) })
  afterTest(t, () => connection.stop()); connection.start(); await live
  const setSnapshot = (messages: ChatMessage[], memoriesStamp = stamp) => hostStore.setState({ ...state, messages, snapshot: { ...state.snapshot, memoriesStamp } }, true)
  setSnapshot([firstNote, secondNote, secretNote])

  async function invoke(args: string[], json = true) {
    const child = spawn(process.execPath, [cli, 'chat', ...args, '--to', MAIN, ...(json ? ['--json'] : []), '--home', home], { cwd: home, env: { HOME: home, HOBKIN_HOME: home, PATH: process.env.PATH ?? '' }, stdio: ['ignore', 'pipe', 'pipe'] })
    const out: Buffer[] = [], err: Buffer[] = []
    child.stdout.on('data', b => out.push(b)); child.stderr.on('data', b => err.push(b))
    const [status] = await once(child, 'close')
    const output = Buffer.concat(out).toString(), error = Buffer.concat(err).toString()
    assert.doesNotMatch(output + error, /fixture-memory-name|fixture-secret-name|fixture-change-[123]|fixture-replacement|private fixture text|notice:private/)
    assert.ok(!(output + error).includes(host.token))
    return { status, out: output, err: error }
  }
  const ok = async (...args: string[]): Promise<ChatWindowReceipt> => {
    const result = await invoke(args)
    assert.equal(result.status, 0, result.err)
    return JSON.parse(result.out).view.chat
  }
  const refused = async (ref: string) => {
    const beforeFocus = page.focusCalls()
    const result = await invoke(['transcript-handoff', ref])
    assert.notEqual(result.status, 0, result.out)
    assert.equal(result.out, '')
    assert.equal(page.focusCalls(), beforeFocus, 'known-stale ref must not move focus')
  }
  const show = () => ok('show')
  const receipt = await show()
  const controls = (id: string) => receipt.transcript!.find(row => row.id === id)!.controls
  assert.deepEqual(controls('notice:first').map(control => control.kind), ['memory-see', 'memory-undo'])
  assert.deepEqual(controls('notice:second').map(control => control.kind), ['memory-see', 'memory-undo'])
  assert.equal(receipt.transcript!.some(row => row.id === secretNote.id), false, 'private line is not published even with a forged native offer')
  const beforeLineState = memoryStore.getState().lines, beforeSeek = memoryStore.getState().seek
  const firstSee = controls('notice:first')[0]!.ref, firstUndo = controls('notice:first')[1]!.ref
  const secondUndo = controls('notice:second')[1]!.ref
  assert.notEqual(firstUndo, secondUndo)
  assert.equal((await ok('transcript-handoff', firstSee)).handoff, 'memory-see-in-window')
  assert.equal(page.activeElement(), first.see)
  assert.equal((await ok('transcript-handoff', secondUndo)).handoff, 'memory-undo-in-window')
  assert.equal(page.activeElement(), second.undo, 'points to the original second change, not its same-name neighbour')
  assert.equal((await ok('transcript-handoff', firstUndo)).handoff, 'memory-undo-in-window')
  assert.equal(page.activeElement(), first.undo)
  const human = await invoke(['transcript-handoff', firstUndo], false)
  assert.equal(human.status, 0, human.err)
  assert.match(human.out, /exact native memory See\/Undo control focused; use it in Hobkin\. Nothing opened and no memory changed\./)
  assert.equal(clicks, 0, 'focus is not an Undo, navigation, or any other memory action')
  assert.equal(useView.getState().screen, 'home')
  assert.deepEqual(memoryStore.getState().lines, beforeLineState)
  assert.equal(memoryStore.getState().seek, beforeSeek)
  first.row.isConnected = false; first.see.isConnected = false; first.undo.isConnected = false
  const replacement = line(firstNote)
  await refused(firstUndo)
  const replacementReceipt = await show()
  const replacementUndo = replacementReceipt.transcript!.find(row => row.id === firstNote.id)!.controls.find(control => control.kind === 'memory-undo')!.ref
  assert.notEqual(replacementUndo, firstUndo)
  assert.equal((await ok('transcript-handoff', replacementUndo)).handoff, 'memory-undo-in-window')
  assert.equal(page.activeElement(), replacement.undo)

  // The exact control is still on screen and its weak registration is still current, but the
  // authoritative notice was replaced by a new change or the memories revision is stale.
  setSnapshot([notice(firstNote.id, 'fixture-replacement'), secondNote, secretNote])
  await refused(replacementUndo)
  const focus = second.undo.focus
  second.undo.focus = () => { focus(); setSnapshot([firstNote, secondNote, secretNote], 'fixture-stamp-2') }
  const raced = await invoke(['transcript-handoff', secondUndo])
  assert.notEqual(raced.status, 0, 'a stamp changed during focus must not yield a successful handoff receipt')
  assert.equal(raced.out, '')
  second.undo.focus = focus
  await refused(secondUndo)
  assert.deepEqual((await show()).transcript, [], 'stale memory lines are omitted rather than leaking their message identities')
  assert.equal(clicks, 0); assert.equal(modelCalls, 0)
  assert.deepEqual(client.view.messages, beforeMessages); assert.deepEqual(client.view.turns, beforeTurns)
  assert.equal(privateLine.row.isConnected, true)
})
