import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { request } from 'node:http'
import test from 'node:test'
import { hostFor } from './support.ts'

const PATH = '/theme-scene'

test('the page a theme draws in may run its own two scripts and reach nothing', async (t) => {
  const host = await hostFor(t)
  const response = await fetch(`http://127.0.0.1:${host.port}${PATH}`)
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('cache-control'), 'no-store')
  const policy = Object.fromEntries(
    response.headers
      .get('content-security-policy')!
      .split('; ')
      .map((rule) => [rule.split(' ')[0], rule.split(' ').slice(1).join(' ')]),
  )
  assert.equal(policy.sandbox, 'allow-scripts', 'no origin of its own, no forms, no windows')
  assert.equal(policy['default-src'], "'none'")
  assert.equal(policy['connect-src'], "'none'")
  assert.equal(policy['worker-src'], 'blob:')
  const scripts = [...(await response.text()).matchAll(/<script>([\s\S]*?)<\/script>/g)].map((match) => match[1]!)
  assert.equal(scripts.length, 1)
  assert.equal(policy['script-src'], `'sha256-${createHash('sha256').update(scripts[0]!).digest('base64')}'`)
  assert.doesNotThrow(() => new Function(scripts[0]!))
})

test('it is given to nobody who asks by another name, or to change something', async (t) => {
  const host = await hostFor(t)
  const ask = (method: string, name: string) =>
    new Promise<number>((resolve, reject) => {
      request({ host: '127.0.0.1', port: host.port, path: PATH, method, headers: { host: name } }, (response) => {
        response.resume()
        resolve(response.statusCode!)
      })
        .on('error', reject)
        .end()
    })
  assert.equal(await ask('GET', 'hobkin.example'), 403)
  assert.equal(await ask('GET', `localhost:${host.port}`), 403)
  assert.equal(await ask('POST', `127.0.0.1:${host.port}`), 403)
  assert.equal(await ask('GET', `127.0.0.1:${host.port}`), 200)
})
