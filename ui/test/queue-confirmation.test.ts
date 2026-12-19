import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { appendFileSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { audioNoteMessage } from '#shared/protocol/audio-note.ts'
import type { HobkinConversation } from '#shared/protocol/hobkins.ts'
import type { ClientMessage, HostMessage } from '#shared/protocol/messages.ts'
import type { SocketLike } from '../src/lib/host/connection.ts'

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}

// The runtime reads HOME and configuration during import. Keep both it and the mounted UI's globals in a child.
if (process.env.HOBKIN_QUEUE_CONFIRMATION_FIXTURE !== '1') {
  test('retry confirms a saved durable steer without queuing it again', { timeout: 30_000 }, async () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), 'hobkin-queue-confirmation-')))
    try {
      const { stdout, stderr } = await promisify(execFile)(process.execPath, ['test', fileURLToPath(import.meta.url)], {
        timeout: 25_000,
        env: { HOME: home, XDG_CONFIG_HOME: home, HOBKIN_HOME: join(home, 'data'), HOBKIN_QUEUE_CONFIRMATION_FIXTURE: '1', PATH: process.env.PATH ?? '' },
      })
      assert.match(stdout + stderr, /1 pass/)
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })
} else {
  test('mounted durable Talk recovers the original steer after the command socket closes', { timeout: 20_000 }, async () => {
    const home = process.env.HOME!
    const root = process.env.HOBKIN_HOME!
    assert.match(home, /\/hobkin-queue-confirmation-[^/]+$/)
    assert.equal(root, join(home, 'data'))

    const { HobkinApplication } = await import('hobkin/src/cli/application.mjs')
    const { atomicJson, initialize } = await import('hobkin/src/cli/config.mjs')
    const { runCommand: dispatch } = await import('../../host/src/commands.ts')
    const { hobkinHandlers } = await import('../../host/src/hobkins.ts')
    const { createStore } = await import('zustand/vanilla')
    const { HostConnection } = await import('../src/lib/host/connection.ts')
    const { applyHostMessage, applyLink, initialHostState } = await import('../src/lib/host/state.ts')
    const { createElement } = await import('react')
    const { mountView, passing, readViews } = await import('./view-draws.ts')
    const realMotion = await import('motion/react')
    const tags = new Map<string, (props: Record<string, unknown>) => ReturnType<typeof createElement>>()
    readViews({
      'motion/react': { ...realMotion, AnimatePresence: passing, motion: new Proxy({}, {
        get: (_target, tag: string) => {
          if (!tags.has(tag)) tags.set(tag, ({ initial: _initial, animate: _animate, exit: _exit, transition: _transition, layout: _layout, ...props }) => createElement(tag, props))
          return tags.get(tag)
        },
      }) },
      'components/ui/tooltip.tsx': { TooltipProvider: passing, Tooltip: passing, TooltipTrigger: ({ render }: { render: React.ReactNode }) => render, TooltipContent: () => null },
    })
    const config = initialize(root, { cwd: home })
    config.main.model = 'fixture/local'
    if (config.background) config.background.model = 'fixture/check'
    atomicJson(join(root, 'config.json'), config)

    const ready = deferred<void>()
    const finish = deferred<{ status: string; text: string; cost: null }>()
    const queued: { text: string; queue: string }[] = []
    type HarnessOptions = { onReady(deliver: (text: string, images: unknown, queue: string) => Promise<{ disposition: 'queued' }>): void }
    const app = await HobkinApplication.open(root, {
      intervalMs: 60_000,
      createMain: async () => ({
        sessionId: 'fixture-main', sessionFile: join(root, 'main.jsonl'), model: { provider: 'fixture', id: 'local' },
        thinkingLevel: 'medium', isStreaming: false, messages: [], getSessionStats: () => ({ cost: 0 }),
        subscribe: () => () => {}, abort: async () => {}, dispose: () => {},
      }),
      runHarness: async (request, options) => {
        if (request.purpose !== 'durable') return { status: 'completed', text: request.prompt, cost: null }
        if (typeof request.sessionFile === 'string') appendFileSync(request.sessionFile, `${JSON.stringify({ prompt: request.prompt })}\n`)
        const { onReady } = options as HarnessOptions
        onReady(async (text, _images, queue) => {
          queued.push({ text, queue })
          return { disposition: 'queued' }
        })
        ready.resolve()
        return finish.promise
      },
    })

    let mounted: Awaited<ReturnType<typeof mountView>> | undefined
    let connection: InstanceType<typeof HostConnection> | undefined
    try {
      const durable = app.hobkins!
      const audioOnly = audioNoteMessage('', { id: '33cb42bc-50a8-4058-8f50-da93a349caf0', file: '/fixture/input.wav',
        durationMs: 3200, peakDb: null, firstSignalMs: null, regionsMs: [] })
      const { id, run } = await durable.start({ cwd: home, text: audioOnly, title: 'Queue fixture', engine: { kind: 'tier', tier: 'mid' } })
      await ready.promise
      const { hobkin } = await durable.read(id)
      assert.equal(hobkin.state, 'working')
      const handlers = {
        ...hobkinHandlers({ app: () => app, home, modelProblem: () => null, claudeMissing: async () => 'No provider in this test' }),
        'slash.list': () => ({ commands: [] }),
        'schedule.runs': () => ({ schedules: [] }),
      }
      const store = createStore(() => initialHostState)
      const requests: Extract<ClientMessage, { type: 'command' }>[] = []
      const pending: Promise<void>[] = []
      let reconnect: (() => void) | undefined
      let noteId: string | undefined
      let missNextRead = false
      const text = 'Only include weekdays.'

      connection = new HostConnection({
        discover: async () => ({ url: 'ws://fixture.invalid', token: 'fixture' }),
        schedule: (retry) => { reconnect = retry },
        onMessage: (message) => store.setState(s => applyHostMessage(s, message), true),
        onLink: (link) => store.setState(s => applyLink(s, link), true),
        createSocket: () => {
          const socket: SocketLike = {
            onopen: null, onclose: null, onerror: null, onmessage: null,
            close: () => socket.onclose?.(),
            send(data) {
              const request: ClientMessage = JSON.parse(data)
              if (request.type !== 'command') return
              requests.push(request)
              pending.push(dispatch(handlers, request.name, request.args).then((result) => {
                if (request.name === 'hobkin.say' && noteId === undefined) {
                  assert.ok(result.ok, JSON.stringify(result))
                  assert.deepEqual(result.value, { run, started: false, queued: true })
                  noteId = (request.args as { noteId: string }).noteId
                  socket.close() // Only after the real dispatcher returns a successful, persisted queue result.
                  return
                }
                if (request.name === 'hobkin.read' && missNextRead) {
                  missNextRead = false
                  assert.ok(result.ok)
                  const read = result.value as HobkinConversation
                  // Simulate a read that sees the same words, but not the original note identity yet.
                  const turns = read.turns.map(turn => ({ ...turn, notes: turn.notes?.map(note => ({ ...note, noteId: crypto.randomUUID() })) }))
                  receive({ type: 'result', id: request.id, ok: true, value: { ...read, turns } })
                } else receive({ type: 'result', id: request.id, ...result })
              }))
            },
          }
          const receive = (message: HostMessage) => socket.onmessage?.({ data: JSON.stringify(message) })
          queueMicrotask(() => {
            receive({ type: 'hello', protocol: 1, home: root, model: 'scripted', owner: { state: 'live', limits: { images: 4, imageBytes: 1 } }, signIn: { status: 'signed-in' }, models: null, viewState: null })
            receive({ type: 'state', rev: 1, reset: true, set: { connection: 'connected', hobkins: [hobkin] } })
          })
          return socket
        },
      })
      class NoLayoutObserver { observe() {} disconnect() {} }
      Object.assign(globalThis, {
        __hobkinHost: { store, connection, holds: 0 },
        MutationObserver: NoLayoutObserver,
        ResizeObserver: NoLayoutObserver,
        requestAnimationFrame: (callback: FrameRequestCallback) => setTimeout(() => callback(performance.now()), 0),
        cancelAnimationFrame: clearTimeout,
      })
      const { HobkinBeside } = await import('../src/features/hobkins/HobkinScreen.tsx')
      const { changeAgentDraft } = await import('../src/features/work/use-agent-draft.ts')
      const { hobkinAgentId } = await import('#shared/protocol/hobkins.ts')
      const agent = hobkinAgentId(id)
      connection.start()
      await new Promise<void>(resolve => setImmediate(resolve))
      mounted = await mountView(() => {
        Object.assign(document, { documentElement: document.body, visibilityState: 'visible' })
        Object.assign(window, { addEventListener() {}, removeEventListener() {} })
        return createElement(HobkinBeside, { id })
      }, true)
      const { container, change } = mounted
      const flushCommands = async () => { await Promise.all(pending.splice(0)) }
      await change(flushCommands)
      assert.ok(requests.some(request => request.name === 'hobkin.read'), 'the page read the active turn before dispatching the steer')

      const { useMicReady } = await import('../src/features/voice/audio-note.ts')
      const micButton = () => container.querySelector('button[aria-label="Mic Ready"]')
      assert.ok(!micButton(), 'reading old recordings does not activate the mic')
      await change(() => useMicReady.setState(new Map([[agent, 'ready' as const]]), true))
      const mic = micButton()
      assert.ok(mic)
      assert.ok(mic.parentElement?.querySelector('[data-end-agent]'), 'the mic toggle shares the top row with End')
      await change(() => mic.click())
      assert.equal(String(micButton()?.getAttribute('aria-pressed')), 'false')
      await change(() => useMicReady.setState(new Map(), true))

      const clip = container.querySelector('button[aria-label="Play your recording"]')
      assert.ok(clip, 'the outgoing audio-only turn can be played')
      assert.equal(clip.textContent, '0:03')
      const inlineReceipt = clip.parentElement?.parentElement?.querySelector('[data-delivery-check]')
      assert.equal(inlineReceipt?.textContent, 'Received', 'the check shares the playback row instead of appearing in an empty bubble')
      assert.equal(clip.closest('[data-step="note"]')?.querySelector('[role="status"]'), inlineReceipt)

      const input = container.querySelector(`textarea[data-chat-draft-target="durable:${id}"]`)
      assert.ok(input)
      const submit = async () => {
        await change(() => changeAgentDraft(agent, text))
        assert.equal(input.value, text)
        // mountView's plain DOM does not implement native form submission; invoke the mounted form's React submit handler.
        const form = input.closest('form')!
        const props = Object.entries(form).find(([key]) => key.startsWith('__reactProps$'))?.[1] as { onSubmit(event: { preventDefault(): void }): void } | undefined
        assert.ok(props?.onSubmit)
        await change(async () => { props.onSubmit({ preventDefault() {} }); await flushCommands() })
      }
      await submit()

      const status = () => container.querySelectorAll('[role="status"]').map(node => node.textContent)
      const retryButton = () => container.querySelectorAll('button').find(node => node.textContent === 'Retry confirmation')
      const rows = () => container.querySelectorAll('[data-chat-queued-entry]')
      const lost = 'Confirmation lost. This message may already be saved.'
      assert.ok(status().includes(lost))
      assert.equal(input.value, '', 'the saved draft is not restored as a sendable message')
      assert.equal(rows().length, 0, 'the pending message is not yet presented as a confirmed steer')
      assert.ok(retryButton()?.disabled, 'retry is visible, but cannot run until reconnected')
      assert.ok(noteId, 'the dropped result belonged to the note sent from the mounted composer')
      const keptNotes = async () => (await durable.read(id)).turns.flatMap(turn => turn.notes ?? [])
      const original = await keptNotes()
      assert.deepEqual(original.map(({ noteId, text, queue }) => ({ noteId, text, queue })), [{ noteId, text, queue: 'steer' }])
      assert.deepEqual(queued, [{ text: `[hobkin-note:${noteId}]\n${text}`, queue: 'steer' }])

      // Run the connection's scheduled reconnect without sleeping or starting any network service.
      await change(async () => {
        assert.ok(reconnect)
        reconnect()
        await new Promise<void>(resolve => setImmediate(resolve))
      })
      await change(flushCommands)
      const retry = async () => {
        const button = retryButton()
        assert.ok(button && !button.disabled)
        const before = requests.length
        await change(async () => { button.click(); await flushCommands() })
        assert.deepEqual(requests.slice(before).map(({ name, args }) => ({ name, args })), [{ name: 'hobkin.read', args: { id } }])
      }
      missNextRead = true
      await retry()
      assert.ok(status().includes(lost))
      assert.equal(container.querySelector('[role="alert"]')?.textContent, 'Hobkin could not confirm that the message was saved.')
      assert.equal(rows().length, 0, 'the same words under another note ID do not confirm this send')
      assert.deepEqual(await keptNotes(), original)
      assert.equal(queued.length, 1)

      await retry()
      assert.ok(status().includes('Message saved.'))
      assert.ok(!status().includes(lost))
      assert.equal(retryButton(), undefined)
      assert.equal(input.value, '')
      assert.equal(rows().length, 1)
      assert.deepEqual(rows()[0]!.childNodes.slice(0, 2).map(node => node.textContent), ['Steer', text])
      assert.deepEqual(await keptNotes(), original, 'the durable note still has the original ID and there is no duplicate')
      assert.equal(queued.length, 1, 'the scripted worker received only the original steer')

      await submit()
      const [first, second, ...others] = await keptNotes()
      assert.deepEqual(first, original[0])
      assert.ok(second?.noteId && second.noteId !== noteId, 'a new intentional send has a distinct ID')
      assert.equal(second.text, text)
      assert.equal(second.queue, 'steer')
      assert.deepEqual(others, [])
      assert.equal(rows().length, 2)
      assert.deepEqual(queued, [
        { text: `[hobkin-note:${noteId}]\n${text}`, queue: 'steer' },
        { text: `[hobkin-note:${second.noteId}]\n${text}`, queue: 'steer' },
      ])
    } finally {
      await mounted?.unmount()
      connection?.stop()
      finish.resolve({ status: 'interrupted', text: '', cost: null })
      await app.close()
    }
  })
}
