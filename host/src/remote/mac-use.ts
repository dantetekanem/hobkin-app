import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { macUse, type MacUse } from 'hobkin/src/cli/confirm-routine.mjs'

const run = promisify(execFile)
const ioreg = async (...args: string[]) => (await run('/usr/sbin/ioreg', args, { timeout: 2_000 })).stdout

/** Who is at this Mac now. Rejects where macOS cannot be asked. */
export async function readMacUse(): Promise<MacUse> {
  const [consoleText, hidText] = await Promise.all([ioreg('-n', 'Root', '-d1'), ioreg('-rd1', '-c', 'IOHIDSystem', '-k', 'HIDIdleTime')])
  return macUse(consoleText, hidText)
}
