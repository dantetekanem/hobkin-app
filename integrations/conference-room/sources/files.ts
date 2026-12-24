import { constants } from 'node:fs'
import { open, realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, sep } from 'node:path'

/** Text a room may read. Data stores, archives and images are not in it. */
export const textFile = /\.(?:md|txt|json|[cm]?[jt]sx?|rs|go|py|swift|rb|[ch](?:pp)?|cs|tla|toml|css|html|kt|java|gd|lua|sql|sh|ini|ya?ml)$/i

/** The real path of a project a room may read: never Home, a folder above it, or a private one. */
export async function projectFolder(project: string) {
  if (!isAbsolute(project)) throw Error('Use a full project path.')
  const [root, home] = await Promise.all([realpath(project), realpath(homedir())])
  if (root === sep || root === home || home.startsWith(root + sep) || root.split(sep).some(part => part.startsWith('.'))) {
    throw Error('Choose a project folder, not Home, a parent or a private directory.')
  }
  return root
}

/** Reads up to `most` bytes of a regular file with one name, at its real path. `whole` says these are all its bytes, and
 * that nobody wrote to it meanwhile. */
export async function readRegular(path: string, most: number) {
  if (await realpath(path) !== path) throw Error('File moved outside the project.')
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = await handle.stat()
    if (!stat.isFile() || stat.nlink !== 1 || await realpath(path) !== path) throw Error('Not a regular project file.')
    const bytes = Buffer.alloc(Math.min(stat.size, most))
    let length = 0
    while (length < bytes.length) {
      const { bytesRead } = await handle.read(bytes, length, bytes.length - length, length)
      if (!bytesRead) break
      length += bytesRead
    }
    if (bytes.subarray(0, length).includes(0)) throw Error('Not a text file.')
    const now = await handle.stat()
    const whole = length === stat.size && now.size === stat.size && now.mtimeMs === stat.mtimeMs && now.ctimeMs === stat.ctimeMs
    return { bytes: bytes.subarray(0, length), stat, whole }
  } finally { await handle.close() }
}
