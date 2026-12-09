import { test } from 'bun:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ChatSend } from '../src/chat-send.ts'
import { chatSendHttp } from '../src/chat-send-http.ts'
import { EventEmitter } from 'node:events'
import type { IncomingMessage, ServerResponse } from 'node:http'

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>(done => { resolve = done })
  return { promise, resolve }
}

const request = { target: 'main:main', requestId: 'request-1', text: 'exact text\n' }
test('bound confirmation, exact receipt, replay and changed content', async () => {
  const root = mkdtempSync(join(tmpdir(), 'chat-send-'))
  let seat = { home: root, dataRoot: root, epoch: 'epoch' }, generation = 1, calls = 0
  let approve = false, afterApproval = () => {}, fail = false
  const control = new ChatSend({ capture: () => seat, bind: () => {
    const held = generation
    return { dispatch: async (text, id, guard) => {
      guard(); if (held !== generation) throw Object.assign(Error(), { code: 'CHAT_STALE' })
      calls++; assert.equal(text, request.text); assert.match(id, /^[0-9a-f-]{36}$/)
      if (fail) throw Error('no ack')
      return { run: id }
    } }
  }, confirm: async prompt => { assert.ok(prompt.includes(request.text)); afterApproval(); return approve } })
  const send = (body = request) => control.run(body, seat, new AbortController().signal)
  try {
    assert.equal((await send()).status, 'cancelled'); assert.equal(calls, 0)
    approve = true
    const accepted = await send({ ...request, requestId: 'request-2' })
    assert.equal(accepted.status, 'accepted'); assert.equal(calls, 1)
    assert.deepEqual(await send({ ...request, requestId: 'request-2' }), accepted)
    assert.equal((await send({ ...request, requestId: 'request-2', text: 'changed' })).status, 'conflict'); assert.equal(calls, 1)
    afterApproval = () => { generation++ }
    assert.equal((await send({ ...request, requestId: 'request-3' })).status, 'stale'); assert.equal(calls, 1)
    afterApproval = () => { seat = { ...seat, epoch: 'changed' } }
    assert.equal((await send({ ...request, requestId: 'request-4' })).status, 'stale'); assert.equal(calls, 1)
    afterApproval = () => { seat = { ...seat, dataRoot: join(root, 'new-data-root') } }
    assert.equal((await send({ ...request, requestId: 'data-root-change' })).status, 'stale'); assert.equal(calls, 1)
    afterApproval = () => {}; fail = true
    assert.equal((await send({ ...request, requestId: 'request-5' })).status, 'unknown'); assert.equal(calls, 2)
    assert.equal((await send({ ...request, requestId: 'request-5' })).status, 'unknown'); assert.equal(calls, 2)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('native destination too large to show exactly is refused before confirmation or dispatch', async () => {
  const root = mkdtempSync(join(tmpdir(), 'chat-context-'))
  const seat = { home: root, dataRoot: root, epoch: 'epoch' }
  let description = '', confirms = 0, dispatches = 0
  const control = new ChatSend({ capture: () => seat, bind: () => ({ description,
    dispatch: async (_text, id) => { dispatches++; return { run: id } },
  }), confirm: async () => { confirms++; return true } })
  try {
    // First exceeds the raw byte bound, second exceeds the expanded printable bound.
    for (const [requestId, context] of [['raw', 'x'.repeat(2001)], ['escaped', '\u202e'.repeat(600)]]) {
      description = context
      assert.equal((await control.run({ ...request, requestId }, seat, new AbortController().signal)).status, 'unsupported')
    }
    assert.equal(confirms, 0); assert.equal(dispatches, 0)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('replay is durable across control recreation and data root change; queued home change cannot dispatch', async () => {
  const root = mkdtempSync(join(tmpdir(), 'chat-replay-'))
  let seat = { home: root, dataRoot: root, epoch: 'epoch' }, calls = 0, confirms = 0
  let gate: ReturnType<typeof deferred> | undefined
  const atDispatch = deferred()
  const options = {
    capture: () => seat,
    confirm: async () => { confirms++; return true },
    bind: () => ({ dispatch: async (_text: string, id: string, guard: () => void) => {
      guard(); if (gate) { atDispatch.resolve(); await gate.promise; guard() }
      calls++; return { run: id }
    } }),
  }
  const body = { ...request, requestId: 'restart' }
  const signal = new AbortController().signal
  try {
    const receipt = await new ChatSend(options).run(body, seat, signal)
    assert.equal(receipt.status, 'accepted')
    seat = { ...seat, epoch: 'restart', dataRoot: join(root, 'new-data-root') }
    assert.deepEqual(await new ChatSend(options).run(body, seat, signal), receipt)
    assert.equal(calls, 1); assert.equal(confirms, 1)
    gate = deferred()
    const queued = new ChatSend(options).run({ ...body, requestId: 'queued-home-change' }, seat, signal)
    await atDispatch.promise
    seat = { ...seat, epoch: 'replacement' }
    gate.resolve()
    assert.equal((await queued).status, 'unknown'); assert.equal(calls, 1)
    assert.equal((await new ChatSend(options).run({ ...body, requestId: 'queued-home-change' }, seat, signal)).status, 'unknown'); assert.equal(calls, 1)
  } finally { rmSync(root, { recursive: true, force: true }) }
})


test('named HTTP endpoint authenticates loopback, exact home/data root, and never reads unrelated routes', async () => {
  const root = mkdtempSync(join(tmpdir(), 'chat-http-'))
  const seat = { home: root, dataRoot: root, epoch: 'epoch' }
  let sent = 0, approved = 0
  const control = new ChatSend({ capture: () => seat, bind: () => ({ dispatch: async (text, id, guard) => { guard(); assert.equal(text, request.text); sent++; return { run: id } } }), confirm: async () => { approved++; return true } })
  const serve = chatSendHttp('secret', () => seat, control)
  const invoke = (headers: Record<string, string>, path = '/chat/send', remoteAddress = '127.0.0.1') => {
    const input = Object.assign(new EventEmitter(), { url: path, method: 'POST', socket: { localPort: 12345, remoteAddress }, headers: {
      host: '127.0.0.1:12345', authorization: 'Bearer secret', 'content-type': 'application/json', 'x-hobkin-home': encodeURIComponent(root), 'x-hobkin-data-root': encodeURIComponent(root), ...headers,
    } })
    let respond!: (value: { code: number; body: { status: string } }) => void
    const reply = new Promise<{ code: number; body: { status: string } }>(resolve => { respond = resolve })
    let code = 0
    const output = Object.assign(new EventEmitter(), { destroyed: false, writableEnded: false,
      writeHead: (status: number) => { code = status; return output },
      end: (text: string) => { output.writableEnded = true; respond({ code, body: JSON.parse(text) }) },
    })
    const matched = serve(input as unknown as IncomingMessage, output as unknown as ServerResponse)
    if (!matched) return Promise.resolve({ code: 0, body: { status: 'unmatched' } })
    input.emit('data', Buffer.from(JSON.stringify({ ...request, requestId: 'http' }))); input.emit('end')
    return reply
  }
  try {
    assert.equal((await invoke({}, '/unrelated')).code, 0)
    assert.equal((await invoke({}, '/chat/send', '10.0.0.1')).code, 403)
    assert.equal((await invoke({ origin: 'https://example.invalid' })).code, 403)
    assert.equal((await invoke({ authorization: 'Bearer wrong' })).code, 401)
    assert.equal((await invoke({ 'x-hobkin-home': 'wrong' })).body.status, 'stale')
    assert.equal((await invoke({ 'x-hobkin-data-root': 'wrong' })).body.status, 'stale')
    assert.equal(sent, 0); assert.equal(approved, 0)
    assert.equal((await invoke({})).body.status, 'accepted')
    assert.equal((await invoke({})).body.status, 'accepted')
    assert.equal(sent, 1); assert.equal(approved, 1)
  } finally { rmSync(root, { recursive: true, force: true }) }
})
