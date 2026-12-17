import { readFileSync, realpathSync } from 'node:fs'
import path from 'node:path'

/** Version sources for packaged builds and for each new development window load. */

const repo = path.resolve(import.meta.dirname, '..')

/** The core is linked into node_modules, which the dev server never watches, so each file is named by its real place. */
function fileAt(relative: string): string {
  const file = path.join(repo, relative)
  try {
    return realpathSync(file)
  } catch {
    return file
  }
}

/** Where each version is kept. */
export const VERSION_FILES = {
  app: fileAt('package.json'),
  core: fileAt('node_modules/hobkin/package.json'),
}

/** A package's version, or `unknown` when its file cannot be read. */
export function versionOf(file: string): string {
  try {
    return (JSON.parse(readFileSync(file, 'utf8')) as { version?: string }).version ?? 'unknown'
  } catch {
    return 'unknown'
  }
}
