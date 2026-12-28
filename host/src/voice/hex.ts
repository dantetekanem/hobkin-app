import { createHash } from 'node:crypto'
import { constants, createReadStream } from 'node:fs'
import { access, mkdir, stat, symlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

interface Pin { size: number; sha256: string }
export interface Download extends Pin { url: string }
export interface Weight extends Download { name: string }
export interface HexCatalog {
  binary: Pin
  archive: Download
  weights: readonly Weight[]
}

const speech = 'whisper-large-v3-turbo-Q8_0.gguf'
const vad = 'silero-vad-v6.2-F32.gguf'
export const HEX: HexCatalog = {
  binary: { size: 107218880, sha256: '9cb1f07fdf997767acb5c40119c4b9d418700c76c206f3fa093eae21d5b72975' },
  archive: {
    url: 'https://github.com/anomalyco/hex/releases/download/v3.7.0/hex-3.7.0-macos-arm64.zip',
    size: 44715945, sha256: '8d1fa5ad01556bce81b991ef35d873e90aa661a84c77593587476439b8f1dba2',
  },
  weights: [
    {
      name: speech, size: 886381824, sha256: 'd5e65f2b0828802ae2c231673d31982cebe3a778c95d9494a9f3efee6bd17448',
      url: `https://huggingface.co/handy-computer/whisper-large-v3-turbo-gguf/resolve/d222c9f621c1128299248f2ded4d8a1820519780/${speech}`,
    },
    {
      name: vad, size: 1241056, sha256: '0d871a800c420fdd5d1b17a3aea4296d1c39608f0ff4a9295eb76457eb1c88e6',
      url: `https://huggingface.co/handy-computer/silero-vad-v6.2-gguf/resolve/a9b2d61c20ae4ddf3644edb34969e8185a485448/${vad}`,
    },
  ],
}

/** Standard Hex installs are read-only inputs. Any missing part lives outside both apps and the user's Hex profile. */
export function hexLocations(user = homedir(), system = '/Applications') {
  const support = join(user, 'Library/Application Support')
  return {
    applications: [system, join(user, 'Applications')],
    models: join(support, 'hex/models'),
    managed: join(support, 'Hobkin/Hex/3.7.0'),
  }
}
export type HexLocations = ReturnType<typeof hexLocations>

async function matches(path: string, pin: Pin): Promise<boolean> {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path, { highWaterMark: 1024 * 1024 })) hash.update(chunk)
  return hash.digest('hex') === pin.sha256
}

// Hash once per file version, including when setup, the microphone check and a clip overlap.
const checks = new Map<string, { version: string; result: Promise<boolean> }>()
async function verified(path: string, pin: Pin) {
  const file = await stat(path, { bigint: true })
  if (!file.isFile() || file.size !== BigInt(pin.size)) return null
  const version = `${file.dev}:${file.ino}:${file.ctimeNs}:${file.mtimeNs}:${pin.sha256}`
  let check = checks.get(path)
  if (check?.version !== version) {
    check = { version, result: matches(path, pin) }
    checks.set(path, check)
  }
  try {
    return await check.result ? { path, modified: file.mtimeNs } : null
  } catch (error) {
    if (checks.get(path) === check) checks.delete(path)
    throw error
  }
}

export const hexCommand = (folder: string) => join(folder, 'Hex.app/Contents/MacOS/hex')
export async function checkCommand(folder: string, catalog: HexCatalog) {
  const path = hexCommand(folder)
  await access(path, constants.X_OK)
  return (await verified(path, catalog.binary))?.path ?? null
}

export async function findCommand(locations: HexLocations, catalog: HexCatalog) {
  for (const folder of [...locations.applications, locations.managed]) {
    const command = await checkCommand(folder, catalog).catch(() => null)
    if (command) return command
  }
  return null
}

export async function findModel(locations: HexLocations, weight: Weight) {
  for (const folder of [locations.models, locations.managed]) {
    const file = await verified(join(folder, weight.name), weight).catch(() => null)
    if (file) return { ...file, weight }
  }
  return null
}

interface HexFiles {
  command: string
  models: NonNullable<Awaited<ReturnType<typeof findModel>>>[]
}

/** Read only. Neither microphone checks nor dictation ever install anything. */
export async function hexFiles(locations = hexLocations(), catalog = HEX): Promise<HexFiles | null> {
  const command = await findCommand(locations, catalog)
  if (!command) return null
  const models: HexFiles['models'] = []
  for (const weight of catalog.weights) {
    const model = await findModel(locations, weight)
    if (!model) return null
    models.push(model)
  }
  return { command, models }
}

/** Hex checks nanosecond mtimes. Keep receipts, preferences and logs beside the disposable WAV. */
export async function hexEnvironment(files: HexFiles, scratch: string): Promise<NodeJS.ProcessEnv> {
  const models = join(scratch, 'models')
  await mkdir(models, { recursive: true, mode: 0o700 })
  for (const { path, modified, weight: { name, size, sha256 } } of files.models) {
    const link = join(models, name)
    await symlink(path, link)
    const receipt = `{"bytes":${size},"sha256":"${sha256}","modified_ns":${modified}}`
    await writeFile(link + '.verified.json', receipt, { flag: 'wx', mode: 0o600 })
  }
  return { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', HOME: scratch, CFFIXED_USER_HOME: scratch, HEX_APPLICATION_SUPPORT_DIR: scratch }
}
