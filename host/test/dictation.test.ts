import assert from 'node:assert/strict'
import { createServer, request } from 'node:http'
import { test } from 'bun:test'
import { APP_ORIGIN, DEV_UI_ORIGIN } from '../src/access.ts'
import { dictationHttp } from '../src/voice/dictation.ts'

const token = 'test-host-token'
const home = '/test home/é'
const cap = 2_880_000
const headers = {
  origin: APP_ORIGIN,
  authorization: `Bearer ${token}`,
  'x-hobkin-home': encodeURIComponent(home),
  'content-type': 'application/octet-stream',
}

async function withServer(
  run: (url: string, closeRoute: () => Promise<void>) => Promise<void>,
  engine: NonNullable<Parameters<typeof dictationHttp>[1]> = {
    available: async () => true,
    transcribe: async () => 'synthetic transcript',
  },
  uploadMs = 1000,
) {
  const route = dictationHttp({ token, home, origins: [APP_ORIGIN, DEV_UI_ORIGIN], uploadMs }, engine)
  const server = createServer((req, res) => { if (!route(req, res)) res.writeHead(404).end() })
  try {
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    assert(address && typeof address !== 'string')
    await run(`http://127.0.0.1:${address.port}/voice/dictation`, route.close)
  } finally {
    server.closeAllConnections()
    await new Promise<void>(resolve => server.close(() => resolve()))
    await route.close()
  }
}

const post = (url: string, body: Uint8Array<ArrayBuffer>, extra = {}) => fetch(url, { method: 'POST', headers: { ...headers, ...extra }, body })

function rawPost(url: string, send: (req: ReturnType<typeof request>) => void, extra = {}) {
  return new Promise<number>((resolve, reject) => {
    const req = request(url, { method: 'POST', headers: { ...headers, ...extra } }, res => {
      res.resume()
      res.once('end', () => resolve(res.statusCode!))
      res.once('error', reject)
    })
    req.once('error', reject)
    send(req)
  })
}

test('dictation requires UI origin, loopback Host, token and encoded home before checking availability', async () => {
  let checks = 0
  await withServer(async url => {
    const head = (extra = {}) => fetch(url, { method: 'HEAD', headers: { ...headers, ...extra } })
    const preflight = await fetch(url, { method: 'OPTIONS', headers: { origin: DEV_UI_ORIGIN } })
    assert.equal(preflight.status, 204)
    assert.equal(preflight.headers.get('access-control-allow-origin'), DEV_UI_ORIGIN)
    assert.match(preflight.headers.get('access-control-allow-methods') ?? '', /HEAD.*POST/)
    assert.equal(preflight.headers.get('access-control-allow-headers'), 'Authorization,Content-Type,X-Hobkin-Home')
    assert.equal(preflight.headers.get('cache-control'), 'no-store')
    assert.equal(preflight.headers.get('vary'), 'Origin')
    assert.equal((await fetch(url, { method: 'HEAD', headers: { authorization: headers.authorization } })).status, 403)
    assert.equal((await head({ origin: 'https://example.invalid' })).status, 403)
    assert.equal(await rawPost(url, req => req.end(), { host: 'localhost:1' }), 403)
    assert.equal((await head({ authorization: 'Bearer test-host-tokeZ' })).status, 401)
    assert.equal((await head({ 'x-hobkin-home': '/somewhere-else' })).status, 409)
    assert.equal((await fetch(url, { headers })).status, 405)
    assert.equal((await fetch(`${url}/other`, { headers })).status, 404)
    assert.equal(checks, 0)
    const ready = await head()
    assert.equal(ready.status, 204)
    assert.equal(ready.headers.get('cache-control'), 'no-store')
    assert.equal(await ready.text(), '')
    assert.equal(checks, 1)
  }, { available: async () => { checks++; return true }, transcribe: async () => '' })
})

test('dictation rejects unavailable, empty, odd, oversized and non-PCM requests', async () => {
  let available = false
  await withServer(async url => {
    assert.equal((await fetch(url, { method: 'HEAD', headers })).status, 503)
    assert.equal((await post(url, new Uint8Array([1, 0]))).status, 503)
    available = true
    assert.equal((await post(url, new Uint8Array([1, 0]), { 'content-type': 'application/json' })).status, 415)
    assert.equal((await post(url, new Uint8Array([1, 0]), { 'content-encoding': 'gzip' })).status, 415)
    assert.equal((await post(url, new Uint8Array())).status, 400)
    assert.equal((await post(url, new Uint8Array([1]))).status, 400)
    assert.equal((await post(url, new Uint8Array(cap + 2))).status, 413)
    assert.equal(await rawPost(url, req => { req.write(Buffer.alloc(cap)); req.end(Buffer.alloc(2)) }), 413)
  }, { available: async () => available, transcribe: async () => assert.fail('invalid audio reached engine') })
})

test('dictation returns silent and spoken responses without caching and hides engine errors', async () => {
  let calls = 0
  await withServer(async url => {
    const silent = await post(url, new Uint8Array(32_000))
    assert.equal(silent.status, 200)
    assert.deepEqual(await silent.json(), { text: '' })
    assert.equal(calls, 0)
    const spoken = await post(url, new Uint8Array([1, 0]))
    assert.equal(spoken.status, 200)
    assert.equal(spoken.headers.get('cache-control'), 'no-store')
    assert.deepEqual(await spoken.json(), { text: 'synthetic transcript' })
    const failure = await post(url, new Uint8Array([1, 0]))
    assert.equal(failure.status, 502)
    assert.doesNotMatch(await failure.text(), /private|synthetic transcript/)
    const maximum = new Uint8Array(cap)
    maximum[0] = 1
    assert.equal((await post(url, maximum)).status, 200)
  }, {
    available: async () => true,
    transcribe: async pcm => {
      assert.equal(pcm[0], 1)
      if (++calls === 2) throw Error('private synthetic transcript')
      return 'synthetic transcript'
    },
  })
})

function latch() {
  let resolve!: () => void
  const promise = new Promise<void>(done => { resolve = done })
  return { promise, resolve }
}

test('one dictation at a time, disconnect aborts it, and incomplete uploads have a deadline', async () => {
  const entered = latch()
  const aborted = latch()
  const release = latch()
  let calls = 0
  await withServer(async url => {
    assert.equal(await rawPost(url, req => { req.write(Buffer.from([1])) }), 408)
    const controller = new AbortController()
    const first = fetch(url, { method: 'POST', headers, body: new Uint8Array([1, 0]), signal: controller.signal }).catch(() => {})
    try {
      await entered.promise
      assert.equal((await post(url, new Uint8Array([1, 0]))).status, 429)
      controller.abort()
      await aborted.promise
      assert.equal((await post(url, new Uint8Array([1, 0]))).status, 429)
    } finally {
      release.resolve()
      await first
    }
    assert.equal((await post(url, new Uint8Array([1, 0]))).status, 200)
  }, {
    available: async () => true,
    transcribe: async (_pcm, signal) => {
      if (++calls > 1) return ''
      signal.addEventListener('abort', () => aborted.resolve(), { once: true })
      entered.resolve()
      await release.promise
      return ''
    },
  }, 80)
})

test('closing dictation aborts and drains the active engine before host exit', async () => {
  const entered = latch()
  const aborted = latch()
  const cleaned = latch()
  await withServer(async (url, closeRoute) => {
    const pending = post(url, new Uint8Array([1, 0]))
    await entered.promise
    let closed = false
    const closing = closeRoute().then(() => { closed = true })
    try {
      await aborted.promise
      assert.equal(closed, false)
      assert.equal((await post(url, new Uint8Array([1, 0]))).status, 503)
    } finally {
      cleaned.resolve()
    }
    await closing
    assert.equal((await pending).status, 502)
  }, {
    available: async () => true,
    transcribe: async (_pcm, signal) => {
      signal.addEventListener('abort', () => aborted.resolve(), { once: true })
      entered.resolve()
      await cleaned.promise
      signal.throwIfAborted()
      return ''
    },
  })
})
