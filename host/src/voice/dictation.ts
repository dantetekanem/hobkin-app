import { execFile } from 'node:child_process'
import { constants } from 'node:fs'
import { access, mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { refusalFor } from '../access.ts'
import { bundledHex, hexEnvironment, WEIGHTS } from './hex.ts'

const bundled = bundledHex(import.meta.dirname)
const hex = bundled ? join(bundled, 'hex') : '/Applications/Hex.app/Contents/MacOS/hex'
const model = 'whisper_large_v3_turbo'
const sampleRate = 16_000
const maxBytes = 90 * sampleRate * 2

type DictationEngine = {
  available(): Promise<boolean>
  transcribe(pcm: Buffer, signal: AbortSignal): Promise<string>
}

function wav(pcm: Buffer): Buffer {
  const header = Buffer.alloc(44)
  header.write('RIFF', 0)
  header.writeUInt32LE(36 + pcm.length, 4)
  header.write('WAVEfmt ', 8)
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20) // PCM
  header.writeUInt16LE(1, 22) // mono
  header.writeUInt32LE(sampleRate, 24)
  header.writeUInt32LE(sampleRate * 2, 28)
  header.writeUInt16LE(2, 32) // bytes per frame
  header.writeUInt16LE(16, 34)
  header.write('data', 36)
  header.writeUInt32LE(pcm.length, 40)
  return Buffer.concat([header, pcm])
}

function runHex(path: string, signal: AbortSignal, env?: NodeJS.ProcessEnv): Promise<string> {
  signal.throwIfAborted()
  return new Promise((resolve, reject) => {
    const child = execFile(hex, ['transcribe', path, '--model', model, '--language', 'auto', '--json'], {
      env, timeout: 75_000, killSignal: 'SIGKILL', maxBuffer: 64 * 1024,
    }, (error, stdout) => {
      signal.removeEventListener('abort', stop)
      try {
        const result: unknown = JSON.parse(stdout)
        if (result && typeof result === 'object' && 'status' in result) {
          if (!error && result.status === 'transcript' && 'text' in result && typeof result.text === 'string') {
            resolve(result.text.trim())
            return
          }
          if (error?.code === 4 && result.status === 'error' && 'code' in result && result.code === 'no-speech') {
            resolve('')
            return
          }
        }
      } catch { /* Never expose subprocess output or parsing failures. */ }
      reject(new Error('Local dictation failed'))
    })
    // Kill on disconnect, but don't release the slot or delete the WAV until the child callback.
    const stop = () => child.kill('SIGKILL')
    signal.addEventListener('abort', stop, { once: true })
  })
}

const localHex: DictationEngine = {
  async available() {
    if (process.platform !== 'darwin') return false
    const folder = bundled ?? join(homedir(), 'Library/Application Support/hex/models')
    try {
      const models = bundled ? WEIGHTS : WEIGHTS.slice(0, 1)
      const [files] = await Promise.all([
        Promise.all(models.map(({ name }) => stat(join(folder, name)))),
        access(hex, constants.X_OK),
        ...models.map(({ name }) => access(join(folder, name), constants.R_OK)),
      ])
      return files.every((file, i) => file.isFile() && (bundled ? file.size === models[i]!.size : file.size > 0))
    } catch { return false }
  },
  async transcribe(pcm, signal) {
    signal.throwIfAborted()
    const dir = await mkdtemp(join(tmpdir(), 'hobkin-dictation-'))
    try {
      const file = join(dir, 'audio.wav')
      await writeFile(file, wav(pcm), { mode: 0o600, flag: 'wx', signal })
      return await runHex(file, signal, bundled ? await hexEnvironment(bundled, dir) : undefined)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  },
}

type Body = { pcm: Buffer } | { status: 400 | 408 | 413 }

function readPcm(req: IncomingMessage, signal: AbortSignal, uploadMs: number): Promise<Body> {
  if (signal.aborted) return Promise.resolve({ status: 400 })
  return new Promise(resolve => {
    // One fixed-size buffer bounds overhead even if the client sends one byte per chunk.
    let pcm: Buffer | undefined = Buffer.alloc(maxBytes)
    let bytes = 0
    const finish = (body: Body) => {
      clearTimeout(timer)
      signal.removeEventListener('abort', aborted)
      req.off('data', receive).off('end', end)
      pcm = undefined
      resolve(body)
    }
    const aborted = () => finish({ status: 400 })
    const end = () => finish(pcm && bytes && bytes % 2 === 0 ? { pcm: pcm.subarray(0, bytes) } : { status: 400 })
    const receive = (chunk: Buffer) => {
      if (!pcm) return
      if (bytes + chunk.length > maxBytes) return finish({ status: 413 })
      bytes += chunk.copy(pcm, bytes)
    }
    const timer = setTimeout(() => finish({ status: 408 }), uploadMs)
    timer.unref()
    signal.addEventListener('abort', aborted, { once: true })
    req.once('error', aborted).once('end', end).on('data', receive)
  })
}

/** UI-only local speech-to-text; never shares audio or text with the voice session. */
export function dictationHttp(o: { token: string; origins: readonly string[]; home: string; uploadMs?: number }, engine = localHex) {
  const home = encodeURIComponent(o.home)
  let active: { controller: AbortController; done: Promise<boolean> } | undefined
  let closed = false
  const serve = (req: IncomingMessage, res: ServerResponse): boolean => {
    if (req.url !== '/voice/dictation') return false
    const reply = (status: number, text?: string) => {
      if (!res.destroyed && !res.writableEnded) res.writeHead(status, {
        'cache-control': 'no-store', 'content-type': 'application/json', connection: 'close',
      }).end(text === undefined ? '' : JSON.stringify({ text }))
      return true
    }
    const { origin } = req.headers
    const { remoteAddress, localPort } = req.socket
    if (!origin || !o.origins.includes(origin) || !['127.0.0.1', '::ffff:127.0.0.1'].includes(remoteAddress ?? '') ||
      ![`127.0.0.1:${localPort}`, `localhost:${localPort}`].includes(req.headers.host ?? '')) return reply(403)
    res.setHeader('Access-Control-Allow-Origin', origin)
    res.setHeader('Vary', 'Origin')
    if (req.method === 'OPTIONS') {
      res.setHeader('Access-Control-Allow-Methods', 'HEAD,POST')
      res.setHeader('Access-Control-Allow-Headers', 'Authorization,Content-Type,X-Hobkin-Home')
      return reply(204)
    }
    if (req.method !== 'HEAD' && req.method !== 'POST') return reply(405)
    const auth = req.headers.authorization
    if (!auth?.startsWith('Bearer ') || refusalFor({ origin, token: auth.slice(7) }, o)) return reply(401)
    if (req.headers['x-hobkin-home'] !== home) return reply(409)
    if (closed) return reply(503)
    if (req.method === 'HEAD') {
      void engine.available().then(ready => reply(ready ? 204 : 503), () => reply(503))
      return true
    }
    if (req.headers['content-type']?.split(';')[0] !== 'application/octet-stream' || req.headers['content-encoding']) return reply(415)
    if (Number(req.headers['content-length']) > maxBytes) return reply(413)
    if (active) return reply(429)
    const controller = new AbortController()
    res.once('close', () => controller.abort())
    const done = (async () => {
      try {
        if (!await engine.available()) return reply(503)
        const body = await readPcm(req, controller.signal, o.uploadMs ?? 10_000)
        if ('status' in body) return reply(body.status)
        return reply(200, body.pcm.some(byte => byte !== 0) ? await engine.transcribe(body.pcm, controller.signal) : '')
      } catch {
        return reply(502)
      }
    })().finally(() => { active = undefined })
    active = { controller, done }
    return true
  }
  return Object.assign(serve, {
    async close() {
      closed = true
      active?.controller.abort()
      await active?.done
    },
  })
}
