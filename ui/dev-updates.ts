import { randomUUID } from 'node:crypto'
import type { Plugin } from 'vite'
import { VERSION_FILES, versionOf } from './build-info.ts'

/** Vite never pushes an update into a running window. The window checks here and chooses when to reload. */
export function devUpdates(): Plugin {
  const epoch = randomUUID()
  let changed = 0
  const revision = () => `${epoch}:${changed}`
  return {
    name: 'hobkin-dev-updates',
    apply: 'serve',
    configureServer(server) {
      server.watcher.add([...Object.values(VERSION_FILES), new URL('../shared/', import.meta.url).pathname, new URL('../integrations/', import.meta.url).pathname])
      server.watcher.on('all', (event, file) => {
        if (['add', 'change', 'unlink'].includes(event) && !/\/(?:test|node_modules)\//u.test(file)) changed++
      })
      server.middlewares.use('/__hobkin_dev_revision', (_req, res) => {
        res.setHeader('Cache-Control', 'no-store')
        res.setHeader('Content-Type', 'text/plain')
        res.end(revision())
      })
    },
    transformIndexHtml() {
      return [
        { tag: 'meta', attrs: { name: 'hobkin-dev-revision', content: revision() }, injectTo: 'head' },
        { tag: 'meta', attrs: { name: 'hobkin-app-version', content: versionOf(VERSION_FILES.app) }, injectTo: 'head' },
        { tag: 'meta', attrs: { name: 'hobkin-core-version', content: versionOf(VERSION_FILES.core) }, injectTo: 'head' },
      ]
    },
  }
}
