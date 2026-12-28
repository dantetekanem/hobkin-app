import { createHash } from 'node:crypto'
import { chmodSync, closeSync, constants, copyFileSync, mkdirSync, openSync, readSync, unlinkSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { WEIGHTS } from '../../host/src/voice/hex.ts'

/** Pinned release inputs, not the user's Hex profile, microphone driver or history. */
const binary = '9cb1f07fdf997767acb5c40119c4b9d418700c76c206f3fa093eae21d5b72975'
const license = '0c267f186f600c6f4d9d229d1792861361f2c433cfb23054fece61f227006344'
const notices = '2febcb892177ca7e05866a3689250c725ffd02f5e4c22792957b553f6185d3a3'

export function stageAsset(source: string, destination: string, expected: string) {
  copyFileSync(source, destination, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE)
  const fd = openSync(destination, 'r')
  const hash = createHash('sha256')
  try {
    const chunk = Buffer.allocUnsafe(1024 * 1024)
    for (let bytes; (bytes = readSync(fd, chunk, 0, chunk.length, null)) > 0;) hash.update(chunk.subarray(0, bytes))
  } finally { closeSync(fd) }
  if (hash.digest('hex') !== expected) {
    unlinkSync(destination)
    throw Error(`Hex asset checksum mismatch: ${source}. Use Hex 3.7.0 and the pinned speech models.`)
  }
}

export function stageHex(root: string) {
  const contents = '/Applications/Hex.app/Contents'
  const out = join(root, 'dictation')
  const models = join(homedir(), 'Library/Application Support/hex/models')
  mkdirSync(out)
  stageAsset(join(contents, 'MacOS/hex'), join(out, 'hex'), binary)
  chmodSync(join(out, 'hex'), 0o755)
  stageAsset(join(contents, 'Resources/LICENSE'), join(out, 'LICENSE'), license)
  stageAsset(join(contents, 'Resources/THIRD_PARTY_NOTICES.md'), join(out, 'THIRD_PARTY_NOTICES.md'), notices)
  for (const { name, sha256 } of WEIGHTS) stageAsset(join(models, name), join(out, name), sha256)
  copyFileSync(join(import.meta.dirname, 'hex-licenses.txt'), join(out, 'MODEL_LICENSES.txt'))
}
