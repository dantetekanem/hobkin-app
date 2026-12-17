import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import type { ViteDevServer } from 'vite'
import { VERSION_FILES, versionOf } from '../build-info.ts'
import { devUpdates } from '../dev-updates.ts'

const appPackage = path.resolve(import.meta.dirname, '../../package.json')

test('the version the app shows is the one in package.json', () => {
  const { version } = JSON.parse(readFileSync(appPackage, 'utf8')) as { version: string }

  assert.equal(VERSION_FILES.app, appPackage)
  assert.equal(versionOf(VERSION_FILES.app), version)
  assert.equal(versionOf(path.join(import.meta.dirname, 'no-such-package.json')), 'unknown')
})

test('Vite advertises the loaded revision and coalesces changes without restarting the server', () => {
  const watched: string[] = []
  const watcher = Object.assign(new EventEmitter(), { add: (files: string[]) => watched.push(...files) })
  let route: () => string = () => { throw Error('No revision route') }
  const server = {
    watcher,
    restart() { throw Error('Must not restart Vite on a version bump') },
    middlewares: { use(path: string, handler: (req: object, res: object) => void) {
      assert.equal(path, '/__hobkin_dev_revision')
      route = () => {
        let value = ''
        handler({}, { setHeader() {}, end(body: string) { value = body } })
        return value
      }
    } },
  }
  const plugin = devUpdates()
  const configure = plugin.configureServer
  const transform = plugin.transformIndexHtml
  assert.equal(typeof configure, 'function')
  assert.equal(typeof transform, 'function')
  if (typeof configure !== 'function' || typeof transform !== 'function') throw Error('Missing development hooks')
  Reflect.apply(configure, {}, [server as unknown as ViteDevServer])
  assert.deepEqual(watched.slice(0, 2), [VERSION_FILES.app, VERSION_FILES.core])
  const loaded = route()
  assert.match(JSON.stringify(Reflect.apply(transform, {}, [])), new RegExp(loaded))
  watcher.emit('all', 'change', VERSION_FILES.app)
  watcher.emit('all', 'change', VERSION_FILES.core)
  assert.equal(route(), loaded.replace(/:0$/u, ':2'))
})
