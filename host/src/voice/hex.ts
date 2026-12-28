import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdir, stat, symlink, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'

export interface Weight { name: string; size: number; sha256: string }

// Exact GGUF revisions and licenses are in scripts/package/hex-licenses.txt.
export const WEIGHTS: readonly Weight[] = [
  { name: 'whisper-large-v3-turbo-Q8_0.gguf', size: 886381824, sha256: 'd5e65f2b0828802ae2c231673d31982cebe3a778c95d9494a9f3efee6bd17448' },
  { name: 'silero-vad-v6.2-F32.gguf', size: 1241056, sha256: '0d871a800c420fdd5d1b17a3aea4296d1c39608f0ff4a9295eb76457eb1c88e6' },
]

/** The packaged host is at Resources/app/host/src/voice. Development uses the user's installed Hex. */
export function bundledHex(voice: string): string | null {
  const app = resolve(voice, '../../..')
  return basename(app) === 'app' ? join(dirname(app), 'dictation') : null
}

const verified = new Map<string, string>()

/** Hex 3.7 checks receipts against nanosecond mtimes, which change when copying the app.
 * Verify each installed asset once per file version. Keep logs and receipts beside the disposable WAV,
 * never in the signed bundle or in a separately installed copy of Hex. */
export async function hexEnvironment(folder: string, scratch: string, weights = WEIGHTS): Promise<NodeJS.ProcessEnv> {
  const models = join(scratch, 'models')
  await mkdir(models, { recursive: true, mode: 0o700 })
  for (const { name, size, sha256 } of weights) {
    const source = join(folder, name)
    const file = await stat(source, { bigint: true })
    if (!file.isFile() || file.size !== BigInt(size)) throw Error('Incomplete dictation model')
    const version = `${file.dev}:${file.ino}:${file.ctimeNs}:${file.mtimeNs}:${sha256}`
    if (verified.get(source) !== version) {
      const hash = createHash('sha256')
      for await (const chunk of createReadStream(source, { highWaterMark: 1024 * 1024 })) hash.update(chunk)
      if (hash.digest('hex') !== sha256) throw Error('Dictation model checksum mismatch')
      verified.set(source, version)
    }
    const link = join(models, name)
    await symlink(source, link)
    const receipt = `{"bytes":${size},"sha256":"${sha256}","modified_ns":${file.mtimeNs}}`
    await writeFile(link + '.verified.json', receipt, { flag: 'wx', mode: 0o600 })
  }
  return { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', HOME: scratch, CFFIXED_USER_HOME: scratch, HEX_APPLICATION_SUPPORT_DIR: scratch }
}
