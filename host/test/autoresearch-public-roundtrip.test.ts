import assert from 'node:assert/strict'
import { execFile, execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { once } from 'node:events'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { WebSocket } from 'ws'
import { isUiDriveView, type UiDriveRequest, type UiDriveView } from '#shared/protocol/ui-drive.ts'
import { DEV_UI_ORIGIN } from '../src/access.ts'
import { afterTest, Client, hostFor, temporaryDirectory } from './support.ts'
import { readMode } from 'hobkin/src/cli/work/store.mjs'
import { focusPreparedAutoresearch } from '../../ui/src/features/hobkins/operator-launch.ts'
import { mountedPage } from '../../ui/test/mounted-page-fixture.ts'

const cli = fileURLToPath(new URL('../../packages/hobkin/src/cli/main.mjs', import.meta.url))
type Launch = Extract<UiDriveRequest['action'], { kind: 'autoresearch-launch' }>

/** The production mounted-form focus selector sees the real form markers and focuses Start without clicking it. */
function mountedLaunchView(action: Launch, cwd: string, home: string, revision: number): UiDriveView {
  const page = mountedPage()
  const form = page.mark('autoresearch-form', 'form', {
    'data-autoresearch-launch': action.project ?? 'discuss',
    'data-autoresearch-tier': action.tier,
    'data-autoresearch-cwd': cwd,
  })
  const start = page.element({ autoresearchStart: 'true' })
  start.attrs.set('data-autoresearch-start', 'true')
  start.textContent = 'Start Autoresearch on This Mac'
  let clicks = 0
  Object.assign(start, { click: () => { clicks++ } })
  form.selectors.set('button[data-autoresearch-start]', start)
  const draft = { ...action, cwd, pin: action.project ? 'a'.repeat(64) : null, home, epoch: 1 } as Parameters<typeof focusPreparedAutoresearch>[1]
  const focused = focusPreparedAutoresearch(page.document, draft, element => !!element?.isConnected, () => true)
  assert.deepEqual(focused, { project: action.project, tier: action.tier, cwd })
  assert.equal(page.document.activeElement, start as unknown as Element)
  assert.match(start.textContent ?? '', /^Start Autoresearch on This Mac$/)
  assert.equal(clicks, 0, 'focus must not activate Start')
  const view: UiDriveView = {
    screen: 'autoresearch-launch', revision, visible: true, focus: null, overlay: 'dialog', selection: null,
    autoresearchLaunch: { project: action.project, tier: action.tier, cwd },
  }
  assert.equal(isUiDriveView(view), true)
  return view
}

test('public autoresearch new uses the authenticated mounted adapter and focuses only the exact ordinary Start form', { timeout: 60_000 }, async t => {
  const base = temporaryDirectory(t), root = join(base, 'state')
  const first = join(base, 'first-checkout'), second = join(base, 'second-checkout')
  mkdirSync(root); mkdirSync(join(root, 'work'))
  for (const checkout of [first, second]) {
    mkdirSync(checkout)
    execFileSync('git', ['-C', checkout, 'init', '-q'])
    execFileSync('git', ['-C', checkout, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@local.invalid', 'commit', '--allow-empty', '-qm', 'base'])
  }
  // Two independently registered code projects deliberately share a display name.
  writeFileSync(join(root, 'work', 'projects.jsonl'), [
    { slug: 'alpha', name: 'Twin fixture', level: 'important', state: 'chosen', path: first, kind: 'code' },
    { slug: 'beta', name: 'Twin fixture', level: 'important', state: 'chosen', path: second, kind: 'code' },
  ].map(project => JSON.stringify(project)).join('\n') + '\n')
  const discussionGoal = join(base, 'discussion-goal.txt'), projectGoal = join(base, 'project-goal.txt')
  writeFileSync(discussionGoal, 'Talk through whether this goal is worth pursuing.')
  writeFileSync(projectGoal, 'Compare the two fixture checkouts without changing them.')

  let modelCalls = 0
  const host = await hostFor(t, { root, keychain: false, integrationFolder: [], scripted: { reply: () => { modelCalls++; return { text: 'Unexpected model call' } } } })
  const observer = await Client.connect(host)
  afterTest(t, () => observer.close())
  await observer.live()
  const workModeBefore = readMode(root)
  assert.equal(workModeBefore.enabled, false)
  const socket = new WebSocket(`${host.url}/?token=${host.token}&ui=1`, { origin: DEV_UI_ORIGIN })
  afterTest(t, () => socket.close())
  await once(socket, 'open')

  const actions: Launch[] = []
  const fixtureErrors: unknown[] = []
  let nextReceipt: ((request: UiDriveRequest) => void) | null = null
  socket.on('message', bytes => {
    const message = JSON.parse(String(bytes)) as Partial<UiDriveRequest> & { type?: string }
    if (message.type !== 'ui-request') return
    const request = message as UiDriveRequest
    if (request.action.kind === 'autoresearch-launch') actions.push(request.action)
    const respond = nextReceipt
    nextReceipt = null
    if (!respond) {
      fixtureErrors.push(Error('unexpected UI request'))
      socket.send(JSON.stringify({ type: 'ui-receipt', id: request.id, ok: false, error: { code: 'unavailable', message: 'No fixture target.' } }))
      return
    }
    try { respond(request) }
    catch (error) {
      fixtureErrors.push(error)
      socket.send(JSON.stringify({ type: 'ui-receipt', id: request.id, ok: false, error: { code: 'unavailable', message: 'Fixture target unavailable.' } }))
    }
  })

  const invoke = (...args: string[]) => new Promise<{ code: number; stdout: string; stderr: string }>(resolve => {
    execFile(process.execPath, [cli, 'autoresearch', 'new', ...args, '--home', root], {
      cwd: base, timeout: 15_000, env: { HOME: base, HOBKIN_HOME: root, HOBKIN_TURN: '', PATH: process.env.PATH ?? '' },
    }, (error, stdout, stderr) => resolve({ code: error ? 1 : 0, stdout, stderr }))
  })
  const prepared = async (args: string[], receipt: (request: UiDriveRequest) => void) => {
    nextReceipt = receipt
    const result = await invoke(...args)
    assert.equal(nextReceipt, null, 'the production host must route the CLI request to its admitted window')
    assert.deepEqual(fixtureErrors, [])
    return result
  }
  const expectAction = (expected: Launch, answer: (request: UiDriveRequest) => UiDriveView) => (request: UiDriveRequest) => {
    assert.deepEqual(request.action, expected)
    assert.equal(request.home, root)
    const view = answer(request)
    socket.send(JSON.stringify({ type: 'ui-receipt', id: request.id, ok: true, view }))
  }
  const assertFocused = (result: { code: number; stdout: string; stderr: string }, expectedText: RegExp) => {
    assert.equal(result.code, 0, `${result.stdout}\n${result.stderr}`)
    assert.match(result.stdout, /Native Start focused\. Nothing has started/)
    assert.match(result.stdout, expectedText)
  }

  const discussion: Launch = { kind: 'autoresearch-launch', project: null, tier: 'mid', goal: 'Talk through whether this goal is worth pursuing.' }
  const discussionResult = await prepared(['--discuss', '--tier', 'mid', '--goal-file', discussionGoal], expectAction(discussion, () =>
    mountedLaunchView(discussion, '~', root, 1)))
  assertFocused(discussionResult, /Home discussion \(not an experiment\)/)

  const alpha: Launch = { kind: 'autoresearch-launch', project: 'alpha', tier: 'high', goal: 'Compare the two fixture checkouts without changing them.' }
  const alphaResult = await prepared(['--project', 'alpha', '--tier', 'high', '--goal-file', projectGoal], expectAction(alpha, () =>
    mountedLaunchView(alpha, first, root, 2)))
  assertFocused(alphaResult, new RegExp(`Project alpha[\\s\\S]*Folder: ${first.replace(/[.*+?^${}()|[\\]\\\\]/g, '\\$&')}`))

  const beta: Launch = { ...alpha, project: 'beta' }
  const betaResult = await prepared(['--project', 'beta', '--tier', 'high', '--goal-file', projectGoal], expectAction(beta, () =>
    mountedLaunchView(beta, second, root, 3)))
  assertFocused(betaResult, new RegExp(`Project beta[\\s\\S]*Folder: ${second.replace(/[.*+?^${}()|[\\]\\\\]/g, '\\$&')}`))

  // A valid Home form returned for a project request is not a fallback: the mounted adapter rejects the wrong scope.
  const wrongHome = { ...alpha, project: null }
  nextReceipt = expectAction(alpha, () => mountedLaunchView(wrongHome, '~', root, 4))
  const wrong = await invoke('--project', 'alpha', '--tier', 'high', '--goal-file', projectGoal)
  assert.equal(nextReceipt, null)
  assert.equal(wrong.code, 1)
  assert.match(`${wrong.stdout}\n${wrong.stderr}`, /UI request failed \(invalid\)/)

  // No admitted UI target remains. A missing project form is reported instead of opening Home.
  socket.close()
  await once(socket, 'close')
  const missing = await invoke('--project', 'beta', '--tier', 'high', '--goal-file', projectGoal)
  assert.equal(missing.code, 1)
  assert.match(`${missing.stdout}\n${missing.stderr}`, /no-window/i)

  assert.deepEqual(actions.map(action => action.project), [null, 'alpha', 'beta', 'alpha'])
  assert.deepEqual(actions.map(action => action.goal), [discussion.goal, alpha.goal, beta.goal, alpha.goal])
  assert.equal(modelCalls, 0)
  assert.equal(observer.view.turns.length, 0, 'preparing forms does not create an agent turn or experiment')
  const workState = (mode: ReturnType<typeof readMode>) => ({ enabled: mode.enabled, queueNow: mode.queueNow, queueNext: mode.queueNext, queueSkipped: mode.queueSkipped, countedStarts: mode.countedStarts })
  assert.deepEqual(workState(readMode(root)), workState(workModeBefore), 'form preparation does not start or change Work mode')
  for (const checkout of [first, second]) assert.equal(execFileSync('git', ['-C', checkout, 'status', '--porcelain'], { encoding: 'utf8' }), '', 'the journey leaves registered checkouts unchanged')
})
