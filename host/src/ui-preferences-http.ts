import { timingSafeEqual } from 'node:crypto'
import { realpathSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { isPreferenceVersion, isVisualPreference } from 'hobkin/src/cli/ui-preferences-contract.mjs'
import { UiSettingsFile } from './ui-settings-file.ts'

type Binding = { home: string; dataRoot: string }
const MAX_BODY = 512

/** A single fixed operation: the host's admitted settings file, never an arbitrary RPC target. */
export function uiPreferencesHttp(token: string, binding: () => Binding | null, inputTimeoutMs = 2000) {
  const expected = Buffer.from(`Bearer ${token}`)
  return (request: IncomingMessage, response: ServerResponse): boolean => {
    if (request.url !== '/settings/set') return false
    const reply = (status: number, body: object) => {
      if (!response.destroyed && !response.writableEnded) response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', connection: 'close' }).end(JSON.stringify(body))
      return true
    }
    const refuse = (status: number, code: string) => reply(status, { status: code })
    const { localPort, remoteAddress } = request.socket
    if (request.headers.origin !== undefined || (remoteAddress !== '127.0.0.1' && remoteAddress !== '::ffff:127.0.0.1') || request.headers.host !== `127.0.0.1:${localPort}`) return refuse(403, 'forbidden')
    if (request.method !== 'POST') return refuse(405, 'invalid')
    const actual = Buffer.from(request.headers.authorization ?? '')
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return refuse(401, 'unauthorized')
    const currentBinding = (): Binding | null => {
      try {
        const selected = binding()
        if (!selected) return null
        const dataRoot = realpathSync(selected.dataRoot)
        return request.headers['x-hobkin-home'] === encodeURIComponent(selected.home) && request.headers['x-hobkin-data-root'] === encodeURIComponent(dataRoot) ? { home: selected.home, dataRoot } : null
      } catch { return null }
    }
    const selected = currentBinding()
    if (!selected) return refuse(409, 'wrong-home-or-unavailable')
    if (request.headers['content-type'] !== 'application/json') return refuse(415, 'invalid')
    if (Number(request.headers['content-length']) > MAX_BODY) return refuse(413, 'invalid')
    let reading = true
    let size = 0
    const chunks: Buffer[] = []
    const finishReading = () => { reading = false; clearTimeout(timer); chunks.length = 0 }
    const timer = setTimeout(() => { finishReading(); refuse(408, 'invalid') }, inputTimeoutMs)
    response.once('close', finishReading)
    request.once('error', () => { finishReading(); refuse(400, 'invalid') })
    request.on('data', (chunk: Buffer) => {
      if (!reading) return
      size += chunk.length
      if (size > MAX_BODY) { finishReading(); refuse(413, 'invalid'); return }
      chunks.push(chunk)
    })
    request.once('end', () => {
      if (!reading || response.destroyed) return
      let value: unknown
      try { value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, size))) }
      catch { finishReading(); refuse(400, 'invalid'); return }
      finishReading()
      if (!value || typeof value !== 'object' || Object.keys(value).length !== 3 || !('key' in value) || !('value' in value) || !('version' in value) || !isVisualPreference(value.key, value.value) || !isPreferenceVersion(value.version)) { refuse(400, 'invalid'); return }
      const fresh = currentBinding()
      if (!fresh || fresh.home !== selected.home || fresh.dataRoot !== selected.dataRoot) { refuse(409, 'wrong-home-or-unavailable'); return }
      // No await between binding verification, compare/write, and the fresh readback.
      try {
        const result = new UiSettingsFile(selected.dataRoot).setPreference(value)
        const status = result.status === 'saved' ? 200 : result.status === 'conflict' ? 409 : 503
        reply(status, result)
      } catch { refuse(503, 'indeterminate') }
    })
    return true
  }
}
