import assert from 'node:assert/strict'
import { test } from 'node:test'
import { HostConnection, type SocketLike } from '../src/lib/host/connection.ts'

test('request-failure notices are live only, including unselected requests and successive retries', async () => {
  const sockets: SocketLike[] = []
  const retries: (() => void)[] = []
  const connection = new HostConnection({
    discover: async () => ({ url: 'ws://example.test', token: 'test' }),
    createSocket: () => {
      const socket: SocketLike = { onopen: null, onmessage: null, onclose: null, onerror: null, send: () => {}, close: () => {} }
      sockets.push(socket)
      return socket
    },
    schedule: (run) => { retries.push(run) },
    onMessage: () => {},
    onLink: () => {},
  })
  let count = 0
  const send = (message: unknown, socket = sockets.at(-1)!) => socket.onmessage?.({ data: JSON.stringify(message) })
  connection.start()
  await Promise.resolve()
  await Promise.resolve()
  send({ type: 'agent-request-failed' })
  const unsubscribe = connection.subscribeAgentRequestFailures(() => { count += 1 })
  send({ type: 'state', reset: true, set: { jobActivity: { old: { failed: true } } } })
  send({ type: 'turn', event: { kind: 'retry-start', attempt: 1 }, seq: 1 })
  assert.equal(count, 0)
  send({ type: 'agent-request-failed' })
  send({ type: 'agent-request-failed' })
  assert.equal(count, 2)
  const previous = sockets.at(-1)!
  previous.onclose?.()
  retries[0]!()
  await Promise.resolve()
  await Promise.resolve()
  send({ type: 'agent-request-failed' }, previous)
  assert.equal(count, 2)
  send({ type: 'agent-request-failed' })
  assert.equal(count, 3)
  unsubscribe()
  send({ type: 'agent-request-failed' })
  assert.equal(count, 3)
  connection.stop()
})
