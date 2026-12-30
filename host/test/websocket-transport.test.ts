import assert from 'node:assert/strict'
import { once } from 'node:events'
import { test } from 'node:test'
import WebSocket from 'ws'
import { DEV_UI_ORIGIN } from '../src/access.ts'
import { listen, socketUrl, type HostServer } from '../src/server.ts'

const token = 'local-test-token'
const SOCKET_DEADLINE_MS = 3_000

function connect(server: HostServer) {
  const url = new URL(socketUrl(server.port))
  url.searchParams.set('token', token)
  return new WebSocket(url, { origin: DEV_UI_ORIGIN })
}

function host(onConnection: (socket: WebSocket) => void) {
  return listen({ port: 0, token, origins: [DEV_UI_ORIGIN], dev: false, onConnection })
}

test('the host receives one complete UTF-8 WebSocket message even across frames', async t => {
  const received: { text: string; binary: boolean }[] = []
  const server = await host(socket => socket.on('message', (data, binary) => {
    received.push({ text: data.toString(), binary })
    socket.send('received')
  }))
  t.after(() => server.close())
  const client = connect(server)
  const signal = AbortSignal.timeout(SOCKET_DEADLINE_MS)
  await once(client, 'open', { signal })

  const text = JSON.stringify({ type: 'command', id: 'request-1', name: 'chat.send', args: { text: 'café' } })
  const bytes = Buffer.from(text)
  const split = bytes.indexOf(Buffer.from('é')) + 1
  const echoed = once(client, 'message', { signal })
  client.send(bytes.subarray(0, split), { binary: false, fin: false })
  client.send(bytes.subarray(split), { fin: true })

  const [reply, binary] = await echoed
  assert.equal(reply.toString(), 'received')
  assert.equal(binary, false)
  assert.deepEqual(received, [{ text, binary: false }])
})

test('stopping the host disconnects all connected windows', async t => {
  const server = await host(() => {})
  let shutdown: Promise<void> | undefined
  const stop = () => (shutdown ??= server.close())
  const clients = [connect(server), connect(server)]
  t.after(async () => {
    for (const client of clients) client.terminate()
    await stop()
  })
  const signal = AbortSignal.timeout(SOCKET_DEADLINE_MS)
  await Promise.all(clients.map(client => once(client, 'open', { signal })))
  assert.equal([...server.sockets()].length, 2)

  const closed = clients.map(client => once(client, 'close', { signal }))
  await Promise.all([stop(), ...closed])
  assert.deepEqual(clients.map(client => client.readyState), [WebSocket.CLOSED, WebSocket.CLOSED])
  assert.deepEqual([...server.sockets()], [])
})
