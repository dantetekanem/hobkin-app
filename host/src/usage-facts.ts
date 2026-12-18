import { execFile } from 'node:child_process'
import { readFile, readdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { resolveDataRoot } from 'hobkin/src/cli/migration/admission.mjs'
import type { UsageFacts } from '#shared/protocol/system.ts'
import { MAIN } from './history.ts'

const run = promisify(execFile)

/** Only successful window sends enter here. Keep the link to the run or report, never the message or attachment. */
export function windowMessageFacts(command: string, args: unknown, result: unknown) {
  const sent = args as { report?: string; run?: string } | null
  const receipt = result as { id?: string; run?: string } | null
  switch (command) {
    case 'conversation.send': return { source: 'main', id: receipt?.id, ...(sent?.report ? { report: sent.report } : {}) }
    case 'agent.say': return { source: 'agent', id: sent?.run }
    case 'hobkin.start': // A new empty conversation has no first message.
    case 'hobkin.say': return receipt?.run ? { source: 'durable', id: receipt.run } : null
    default: return null
  }
}

/** `du -sk` output: "123456\t/path" in kilobytes, as bytes. */
export function parseDu(output: string): number | null {
  const kilobytes = Number(/^\s*(\d+)/.exec(output)?.[1])
  return Number.isFinite(kilobytes) ? kilobytes * 1024 : null
}

const inFlightUsage = new Map<string, Promise<UsageFacts>>()

/** Read from hobkin's own files and never written: `initializedAt` in its config, and its main conversation files. */
export function usageFacts(root: string, backups: string): Promise<UsageFacts> {
  const data = resolve(resolveDataRoot(root))
  const key = `${data}\0${backups}`
  const active = inFlightUsage.get(key)
  if (active) return active
  const size = (path: string) => run('du', ['-sk', path], { timeout: 15_000 }).then(({ stdout }) => parseDu(stdout), () => null)
  const work = Promise.all([
    readFile(join(data, 'config.json'), 'utf8').then((text) => JSON.parse(text) as { initializedAt?: unknown }, () => ({}) as { initializedAt?: unknown }),
    readdir(join(data, 'sessions')).catch(() => [] as string[]),
    size(data),
    size(backups),
  ]).then(([config, files, homeBytes, backupsBytes]): UsageFacts => {
    const at = typeof config.initializedAt === 'string' && Number.isFinite(Date.parse(config.initializedAt)) ? config.initializedAt : null
    let conversations = 0
    for (let i = 0; i < files.length; i++) if (MAIN.test(files[i]!)) conversations += 1
    return { firstLoginAt: at, conversations, homeBytes, backupsBytes }
  }).finally(() => {
    if (inFlightUsage.get(key) === work) inFlightUsage.delete(key)
  })
  inFlightUsage.set(key, work)
  return work
}
