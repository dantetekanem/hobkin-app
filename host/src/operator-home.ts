import { lstatSync, realpathSync } from 'node:fs'
import { resolveDataRoot } from 'hobkin/src/cli/migration/admission.mjs'

function directoryId(path: string) {
  const stat = lstatSync(path, { bigint: true })
  const uid = process.getuid?.()
  return stat.isDirectory() && uid !== undefined && stat.uid === BigInt(uid) && (stat.mode & 0o022n) === 0n
    ? `${stat.dev}:${stat.ino}` : null
}

interface Directories { home: string; dataRoot: string; homeId: string; dataId: string }

function inspect(selected: string | null, directory: string, expected?: Directories) {
  if (!selected) return null
  try {
    const home = realpathSync(selected), homeId = directoryId(home)
    // Reject path reuse before consulting any migration record in a replacement directory.
    if (!homeId || (expected && (home !== expected.home || homeId !== expected.homeId))) return null
    const dataRoot = realpathSync(directory), dataId = home === dataRoot ? homeId : directoryId(dataRoot)
    if (!dataId || (expected && (dataRoot !== expected.dataRoot || dataId !== expected.dataId))) return null
    return resolveDataRoot(home) === dataRoot ? { home, dataRoot, homeId, dataId } : null
  } catch { return null }
}

/** Bind operator commands to the directories this host opened, even if the same paths are reused. */
export class OperatorHome {
  private startup: ReturnType<typeof inspect> | undefined

  /** Called once after a fresh home exists; never repair a failed admission from request data. */
  pin(home: string | null, dataRoot: string): void {
    if (this.startup === undefined) this.startup = inspect(home, dataRoot)
  }

  current(home: string | null, dataRoot: string) {
    const expected = this.startup
    if (!expected) return null
    const found = inspect(home, dataRoot, expected)
    return found ? { home: found.home, dataRoot: found.dataRoot } : null
  }
}
