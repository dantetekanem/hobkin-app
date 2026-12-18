import { timingSafeEqual } from 'node:crypto'
import { lstatSync, realpathSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { resolveDataRoot } from 'hobkin/src/cli/migration/admission.mjs'
import { readUiSettingsFile } from 'hobkin/src/cli/ui-settings-reader.mjs'
import { isPreferenceChange, UiSettingsFile } from './ui-settings-file.ts'
import { isStructuredChange } from 'hobkin/src/cli/structured-preferences.mjs'

type Binding = { home: string; dataRoot: string; epoch: string }
/** A notification for the same admitted window only. Never pass the settings document or its values. */
export type SavedPreference = Readonly<Binding & { key: string; version: string }>
export type PreferenceWindowState = 'applied' | 'pending' | 'stale' | 'unavailable'
type Observe = (change: SavedPreference) => PreferenceWindowState | Promise<PreferenceWindowState>
const MAX_BODY = 512

async function observeWindow(observe: Observe, change: SavedPreference, timeoutMs: number): Promise<PreferenceWindowState> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const timeout = new Promise<'unavailable'>(resolve => { timer = setTimeout(() => resolve('unavailable'), timeoutMs) })
    const result = await Promise.race([observe(change), timeout])
    return result === 'applied' || result === 'pending' || result === 'stale' ? result : 'unavailable'
  } catch { return 'unavailable' }
  finally { clearTimeout(timer) }
}

function identity(directory: string) {
  const stat = lstatSync(directory, { bigint: true })
  const uid = process.getuid?.()
  if (!stat.isDirectory() || uid === undefined || stat.uid !== BigInt(uid) || (stat.mode & 0o022n) !== 0n) throw Error('Unverified settings directory.')
  return `${stat.dev}:${stat.ino}`
}

function directories(home: string, dataRoot: string) {
  const sameInput = dataRoot === home
  home = realpathSync(home)
  dataRoot = sameInput ? home : realpathSync(dataRoot)
  // An upgraded home uses only its verified active data directory, never the outer settings file.
  if (dataRoot !== resolveDataRoot(home)) throw Error('Unverified settings directory.')
  const homeId = identity(home)
  return { home, dataRoot, homeId, dataId: dataRoot === home ? homeId : identity(dataRoot) }
}

/** Fixed set/reset routes, never an arbitrary RPC target or path. */
export function uiPreferencesHttp(token: string, binding: () => Binding | null, onSaved?: Observe, inputTimeoutMs = 2000, windowTimeoutMs = 5000) {
  const expected = Buffer.from(`Bearer ${token}`)
  let startup: ReturnType<typeof directories> | null | undefined
  // Called at startup AFTER host.json creates a fresh home. Never select or repin a directory on a CLI request.
  const pin = (home: string | null, dataRoot: string) => {
    if (startup !== undefined) return
    startup = null
    try { if (home) startup = directories(home, dataRoot) } catch { /* No verified directory; refuse until restart. */ }
  }
  const serve = (request: IncomingMessage, response: ServerResponse): boolean => {
    const operation = request.url === '/settings/set' ? 'set' : request.url === '/settings/reset' ? 'reset' : request.url === '/settings/structured' ? 'structured' : null
    if (!operation) return false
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
    const currentBinding = () => {
      try {
        if (!startup) return null
        const selected = binding()
        if (!selected?.epoch) return null
        const { home, dataRoot, homeId, dataId } = directories(selected.home, selected.dataRoot)
        const { epoch } = selected
        if (home !== startup.home || dataRoot !== startup.dataRoot || homeId !== startup.homeId || dataId !== startup.dataId ||
          request.headers['x-hobkin-home'] !== encodeURIComponent(home) || request.headers['x-hobkin-data-root'] !== encodeURIComponent(dataRoot) ||
          (request.headers['x-hobkin-epoch'] !== undefined && request.headers['x-hobkin-epoch'] !== epoch)) return null
        return { home, dataRoot, epoch }
      } catch { return null }
    }
    const selected = currentBinding()
    if (!selected) return refuse(409, 'wrong-home-or-unavailable')
    const stillPinned = () => currentBinding()?.epoch === selected.epoch
    if (request.headers['content-type'] !== 'application/json') return refuse(415, 'invalid')
    // One bounded verb list can contain JSON-escaped characters. Keep scalar requests at their existing limit.
    const maxBody = operation === 'structured' ? 25_000 : MAX_BODY
    if (Number(request.headers['content-length']) > maxBody) return refuse(413, 'invalid')
    let reading = true
    let size = 0
    const chunks: Buffer[] = []
    const finishReading = () => { reading = false; clearTimeout(timer); chunks.length = 0 }
    const timer = setTimeout(() => { finishReading(); refuse(408, 'invalid') }, inputTimeoutMs)
    response.once('close', finishReading)
    request.once('error', () => { if (reading) { finishReading(); refuse(400, 'invalid') } })
    request.on('data', (chunk: Buffer) => {
      if (!reading) return
      size += chunk.length
      if (size > maxBody) { finishReading(); refuse(413, 'invalid'); return }
      chunks.push(chunk)
    })
    request.once('end', async () => {
      if (!reading || response.destroyed) return
      let value: unknown
      try { value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, size))) }
      catch { finishReading(); refuse(400, 'invalid'); return }
      finishReading()
      if (operation === 'structured') {
        if (!isStructuredChange(value)) { refuse(400, 'invalid'); return }
        if (!stillPinned()) { refuse(409, 'wrong-home-or-unavailable'); return }
        // The native sync will discover this revision as an external edit; no claim about visibility or local drafts.
        try {
          const result = new UiSettingsFile(selected.dataRoot).changeStructured(value)
          reply(result.status === 'saved' ? 200 : result.status === 'conflict' ? 409 : 503,result)
        } catch { refuse(503,'indeterminate') }
        return
      }
      if (!isPreferenceChange(operation, value)) { refuse(400, 'invalid'); return }
      if (!stillPinned()) { refuse(409, 'wrong-home-or-unavailable'); return }
      const { home, dataRoot, epoch } = selected
      const file = new UiSettingsFile(dataRoot)
      // No await between binding verification, compare/write, and the fresh readback.
      let result
      try { result = operation === 'set' ? file.setPreference(value) : file.resetPreference(value) }
      catch { refuse(503, 'indeterminate'); return }
      if (result.status !== 'saved') { reply(result.status === 'conflict' ? 409 : 503, result); return }
      if (!onSaved) { reply(200, result); return }
      let window = await observeWindow(onSaved, { home, dataRoot, epoch, key: value.key, version: result.version }, windowTimeoutMs)
      // The commit succeeded even if a renderer went away. Its observation cannot speak for a later revision/owner.
      try { if (!stillPinned() || readUiSettingsFile(dataRoot).version !== result.version) window = 'stale' }
      catch { window = 'unavailable' }
      reply(200, { ...result, window })
    })
    return true
  }
  return Object.assign(serve, { pin })
}
