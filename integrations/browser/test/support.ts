import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { TestContext } from 'node:test'
import { Check } from 'typebox/value'
import { Unavailable, type CommandOutcome } from '#host/commands.ts'
import type { AgentTool, HostContext, HostPart, ToolAnswer } from '#host/integration-contract.ts'
import manifest from '../integration.ts'
import browserPart from '../host.ts'
import type { BrowserState } from '../protocol.ts'

/** What the browser host tests share: a temporary data root, a fake host context, and typed command/tool helpers. */

/** A private folder that goes when the test ends. */
export function temporaryFolder(t: TestContext): string {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'hobkin-browser-test-')))
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  return folder
}

export interface Fakes {
  /** What the part is handed as `context.options`. */
  options?: Record<string, unknown>
  /** hobkin's data folder. Without it hobkin is not open. */
  root?: string
  live?: boolean
  connected?: () => boolean
  hobkin?: () => unknown
  openLocalFile?: HostContext['openLocalFile']
}

export function fakeContext(fakes: Fakes = {}) {
  const heard = { changed: 0, logs: [] as string[], onChange: undefined as (() => void) | undefined }
  const closed = (): never => {
    throw new Unavailable('hobkin is not open.')
  }
  const context: HostContext = {
    id: 'browser',
    live: fakes.live ?? false,
    options: fakes.options ?? {},
    log: (line) => void heard.logs.push(line),
    changed: () => {
      heard.changed += 1
      heard.onChange?.()
    },
    connected: fakes.connected ?? (() => true),
    hobkin: (fakes.hobkin as HostContext['hobkin']) ?? closed,
    dataRoot: () => fakes.root ?? closed(),
    ...(fakes.openLocalFile ? { openLocalFile: fakes.openLocalFile } : {}),
    snapshotWork: () => undefined,
    startWorkflow: async () => closed(),
  }
  return { context, heard }
}

export type Part = HostPart & { heard: ReturnType<typeof fakeContext>['heard'] }

export async function partFor(fakes: Fakes = {}): Promise<Part> {
  const { context, heard } = fakeContext(fakes)
  return Object.assign(await browserPart(context), { heard })
}

/** A browser host part backed by a fresh temporary data folder. */
export async function readyPart(t: TestContext, options: Record<string, unknown> = {}, more: Pick<Fakes, 'connected' | 'hobkin' | 'openLocalFile'> = {}) {
  const root = temporaryFolder(t)
  const part = await partFor({ root, ...more, options })
  return { part, root }
}

export const stateOf = (part: HostPart): BrowserState => part.state!() as BrowserState

/** A command as the host runs it: its arguments checked against the manifest first, and what the handler throws turned into a refusal. */
export async function run(part: HostPart, name: keyof typeof manifest.commands, args: unknown = {}): Promise<CommandOutcome> {
  if (!Check(manifest.commands[name].args, args)) return { ok: false, error: { code: 'invalid-arguments', message: `${name} was given the wrong arguments.` } }
  const handler = part.handlers?.[name]
  if (!handler) return { ok: false, error: { code: 'unavailable', message: `${name} does not run in the host.` } }
  try {
    return { ok: true, value: await (handler as (args: unknown) => unknown)(args) }
  } catch (error) {
    return { ok: false, error: { code: error instanceof Unavailable ? 'unavailable' : 'failed', message: error instanceof Error ? error.message : String(error) } }
  }
}

/** The value a command answered, or a failed test with its refusal. */
export async function answered<Value>(part: HostPart, name: keyof typeof manifest.commands, args: unknown = {}): Promise<Value> {
  const outcome = await run(part, name, args)
  if (!outcome.ok) throw Error(`${name} was refused: ${outcome.error.message}`)
  return outcome.value as Value
}

export const runTool = (part: HostPart): AgentTool => part.tools!.find((tool) => tool.name === 'run')!

let calls = 0

/** One call of the tool as the host makes it: arguments checked against its schema, and the answer as text and whether it failed. */
export async function callTool(part: HostPart, args: Record<string, unknown>, agent = '#main', signal?: AbortSignal): Promise<{ text: string; failed: boolean }> {
  const tool = runTool(part)
  assert.equal(Check(tool.parameters, args), true, `the arguments fit the tool's schema: ${JSON.stringify(args)}`)
  const answer: ToolAnswer = await tool.execute(args, { agent, id: `call-${(calls += 1)}`, ...(signal ? { signal } : {}) })
  return typeof answer === 'string' ? { text: answer, failed: false } : { text: answer.text, failed: answer.failed === true }
}

/** Writes a file, with the folders above it. */
export function put(file: string, content = ''): void {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, content)
}

/** Waits until `ready` says yes, looking again each turn of the event loop. */
export async function until(ready: () => boolean, what: string): Promise<void> {
  for (const deadline = performance.now() + 2000; performance.now() < deadline;) {
    if (ready()) return
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  throw Error(`Waited for ${what}, and it never came.`)
}
