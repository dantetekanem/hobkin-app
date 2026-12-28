import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { copyFile, mkdir, mkdtemp, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { promisify } from 'node:util'
import type { HexState } from '#shared/protocol/setup.ts'
import { checkCommand, findCommand, findModel, HEX, hexFiles, hexLocations, type Download, type HexCatalog, type HexLocations } from './hex.ts'

interface InstallHost { live: boolean; real: boolean; dev: boolean; repo: string; platform: string; arch: string }

/** Only the installed Mac app offers the opt-in download. Eligibility alone never starts it. */
export function packagedHex(host: InstallHost): boolean {
  return host.live && host.real && !host.dev && host.platform === 'darwin' && host.arch === 'arm64'
    && host.repo.endsWith('.app/Contents/Resources/app')
}

type Get = (url: string, signal: AbortSignal) => Promise<Response>
const getRelease: Get = (url, signal) => fetch(url, { signal, credentials: 'omit' })

/** The speech download is almost 900 MB. Bound it on the wire and keep only verified bytes. */
async function download(asset: Download, path: string, get: Get, stop: AbortSignal) {
  const signal = AbortSignal.any([stop, AbortSignal.timeout(30 * 60_000)])
  const response = await get(asset.url, signal)
  if (!response.ok || !response.body) {
    await response.body?.cancel()
    throw Error('Hex download failed')
  }
  const hash = createHash('sha256')
  async function* checked(body: ReadableStream<Uint8Array>) {
    let size = 0
    for await (const chunk of body) {
      size += chunk.byteLength
      if (size > asset.size) throw Error('Oversized Hex download')
      hash.update(chunk)
      yield chunk
    }
    if (size !== asset.size || hash.digest('hex') !== asset.sha256) throw Error('Invalid Hex download')
  }
  await pipeline(checked(response.body), createWriteStream(path, { flags: 'wx', mode: 0o600 }), { signal })
}

const run = promisify(execFile)
async function signedApp(zip: string, into: string, signal: AbortSignal) {
  const options = { signal, timeout: 60_000, env: { PATH: '/usr/bin:/bin' } }
  await run('/usr/bin/ditto', ['-x', '-k', zip, into], options)
  const requirement = 'anchor apple generic and identifier "anomaly.hex" and certificate leaf[subject.OU] = "5NZ4Q7NXJ4"'
  await run('/usr/bin/codesign', ['--verify', '--deep', '--strict', '-R=' + requirement, join(into, 'Hex.app')], options)
}

export interface HexInstallOptions {
  locations?: HexLocations
  catalog?: HexCatalog
  get?: Get
  unpack?: typeof signedApp
}

/** Never run Hex's model installer: it switches the user's selected model. Each verified part survives a retry. */
export async function installHex(signal: AbortSignal, {
  locations = hexLocations(), catalog = HEX, get = getRelease, unpack = signedApp,
}: HexInstallOptions = {}) {
  signal.throwIfAborted()
  const command = await findCommand(locations, catalog)
  const missing = []
  for (const weight of catalog.weights) {
    if (!await findModel(locations, weight)) missing.push(weight)
  }
  if (command && !missing.length) return
  signal.throwIfAborted()
  const { managed } = locations
  await mkdir(managed, { recursive: true, mode: 0o700 })
  const staging = await mkdtemp(join(managed, '.install-'))
  try {
    if (!command) {
      const zip = join(staging, 'Hex.zip')
      await download(catalog.archive, zip, get, signal)
      await unpack(zip, staging, signal)
      if (!await checkCommand(staging, catalog)) throw Error('Unexpected Hex executable')
      signal.throwIfAborted()
      await rename(join(staging, 'Hex.app'), join(managed, 'Hex.app'))
    }
    for (const weight of missing) {
      signal.throwIfAborted()
      const part = join(staging, weight.name)
      await download(weight, part, get, signal)
      signal.throwIfAborted()
      await rename(part, join(managed, weight.name))
    }
    if (!await hexFiles(locations, catalog)) throw Error('Incomplete Hex install')
    if (missing.length) await copyFile(new URL('../../../scripts/package/hex-licenses.txt', import.meta.url), join(managed, 'MODEL_LICENSES.txt'))
  } finally {
    await rm(staging, { recursive: true, force: true })
  }
}

interface HexSetupOptions {
  available?: () => Promise<boolean>
  install?: (signal: AbortSignal) => Promise<void>
  changed?: (state: HexState) => void
}

/** One installer per host. Looking at setup or Settings can only check local files. */
export class HexSetup {
  private readonly stop = new AbortController()
  private checking?: Promise<HexState>
  private running?: Promise<void>
  private current: HexState = 'unchecked'

  private readonly options: HexSetupOptions

  constructor(options: HexSetupOptions = {}) {
    this.options = options
  }

  get state(): HexState { return this.current }

  private set(state: HexState) {
    if (this.current === state || this.stop.signal.aborted) return
    this.current = state
    this.options.changed?.(state)
  }

  check(): Promise<HexState> {
    if (this.stop.signal.aborted || this.running) return Promise.resolve(this.state)
    if (this.checking) return this.checking
    const available = this.options.available?.() ?? hexFiles().then(Boolean)
    // A click, a later check or shutdown can invalidate this read before hashing finishes.
    const read = available.then(ready => {
      if (this.checking === read) {
        if (ready) this.set('ready')
        else if (this.state !== 'failed') this.set('missing')
      }
      return this.state
    }).finally(() => { if (this.checking === read) this.checking = undefined })
    this.checking = read
    return read
  }

  /** A press in either panel starts one attempt. Neither a failed attempt nor reopening a panel retries it. */
  start(): Promise<void> {
    if (this.running) return this.running
    if (this.stop.signal.aborted || (this.state !== 'missing' && this.state !== 'failed')) return Promise.resolve()
    this.checking = undefined
    this.set('installing')
    const install = this.options.install ?? installHex
    this.running = install(this.stop.signal).then(
      () => this.set('ready'),
      () => this.set('failed'),
    ).finally(() => { this.running = undefined })
    return this.running
  }

  async close() {
    this.stop.abort()
    this.checking = undefined
    await this.running
  }
}
