import { sep } from 'node:path'
import { extensionPaths } from 'hobkin/src/cli/pi-extensions.mjs'

/**
 * pi-autoresearch as the host meets it (_specs/080-autoresearch): whether Pi would load it for a durable hobkin's folder.
 * A durable hobkin's Pi loads what Pi would load there (`namingExtensions` in hobkin's `harnesses.mjs`), so the host
 * asks the same question, the same way, and installs or starts nothing to answer it.
 */

const PACKAGE = 'pi-autoresearch'

export const AUTORESEARCH_MISSING =
  'Pi does not load pi-autoresearch in this folder, so Autoresearch cannot run. Install it from Settings › Check this Mac, or turn it on in Extensions.'

/** Why an Autoresearch hobkin cannot run in `cwd`, or null when Pi loads pi-autoresearch there. A failed look says so. */
export async function autoresearchMissing(cwd: string, paths: (cwd: string) => Promise<string[]> = extensionPaths): Promise<string | null> {
  try {
    const loaded = await paths(cwd)
    return loaded.some((path) => path.split(sep).includes(PACKAGE)) ? null : AUTORESEARCH_MISSING
  } catch (error) {
    return `hobkin could not read which extensions Pi loads here: ${error instanceof Error ? error.message : String(error)}`
  }
}
