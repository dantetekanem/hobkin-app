import assert from 'node:assert/strict'
import { createConnection } from 'node:net'
import { test } from 'node:test'
import { WebSocket } from 'ws'
import { DEV_UI_ORIGIN } from '../src/access.ts'
import { listen, parseRequestUrl } from '../src/server.ts'
import { afterTest } from './support.ts'

function rawTcpExchange(port: number, payload: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = createConnection({ host: '127.0.0.1', port })
    const chunks: Buffer[] = []
    socket.setTimeout(3_000, () => {
      socket.destroy()
      reject(Error('Timed out waiting for TCP response'))
    })
    socket.once('error', reject)
    socket.on('data', (chunk) => chunks.push(Buffer.from(chunk)))
    socket.once('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    socket.once('connect', () => socket.write(payload))
  })
}

test('parseRequestUrl rejects missing, non-origin-form, and protocol-relative targets without throwing', () => {
  for (const invalid of [undefined, '', 'http://127.0.0.1/', 'https://example.com/x', '//:80', '//evil.com/path', '/\\:80', '/\\evil.com']) {
    assert.equal(parseRequestUrl(invalid), null, `expected null for ${String(invalid)}`)
  }
  const root = parseRequestUrl('/')
  assert.equal(root?.pathname, '/')
  const ws = parseRequestUrl('/?token=abc123')
  assert.equal(ws?.pathname, '/')
  assert.equal(ws?.searchParams.get('token'), 'abc123')
  const dev = parseRequestUrl('/dev/handshake')
  assert.equal(dev?.pathname, '/dev/handshake')
})

test('server returns 400 on malformed //:80 HTTP and WebSocket upgrade requests without crashing or invoking handlers', async (t) => {
  let served = 0
  let connected = 0
  const token = 'test-token-1234'
  const server = await listen({
    port: 0,
    token,
    origins: [DEV_UI_ORIGIN],
    dev: true,
    onConnection: (socket) => {
      connected++
      socket.close()
    },
    serve: () => {
      served++
      return false
    },
  })
  afterTest(t, () => server.close())

  // Raw HTTP GET //:80 must return 400 without throwing or hitting serve().
  const httpResp = await rawTcpExchange(server.port, 'GET //:80 HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n')
  assert.match(httpResp, /^HTTP\/1\.1 400 Bad Request\r\n/)
  assert.equal(served, 0)

  // Raw WS upgrade GET //:80 must return 400 Connection: close before auth/onConnection.
  const wsResp = await rawTcpExchange(
    server.port,
    [
      'GET //:80 HTTP/1.1',
      `Host: 127.0.0.1:${server.port}`,
      `Origin: ${DEV_UI_ORIGIN}`,
      'Upgrade: websocket',
      'Connection: Upgrade',
      'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==',
      'Sec-WebSocket-Version: 13',
      '',
      '',
    ].join('\r\n'),
  )
  assert.equal(wsResp, 'HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n')
  assert.equal(connected, 0)

  // Host stays alive and serves subsequent valid HTTP and WebSocket requests normally.
  const handshake = await fetch(`http://127.0.0.1:${server.port}/dev/handshake`, { headers: { origin: DEV_UI_ORIGIN } })
  assert.equal(handshake.status, 200)
  await new Promise<void>((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${server.port}/?token=${token}`, { headers: { origin: DEV_UI_ORIGIN } })
    ws.once('open', () => resolve())
    ws.once('error', reject)
  })
  assert.equal(connected, 1)
})
