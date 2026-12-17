import { isRefusedPlace, OWN_WINDOW_REFUSAL } from './places.ts'

/**
 * Pure validation for native Canvas browser steps. Rejects unknown verbs, invalid fields, non-http(s) URLs,
 * embedded credentials, and Hobkin's own window addresses before anything reaches the shell.
 */

export const VERBS = [
  'open', 'read', 'click', 'dblclick', 'rightclick', 'fill', 'type', 'drag', 'upload', 'press', 'select', 'hover', 'scroll', 'wait',
  'back', 'forward', 'reload', 'screenshot', 'console', 'signin', 'close', 'handoff', 'help',
] as const
export type Verb = (typeof VERBS)[number]
export const READ_KINDS = ['elements', 'text', 'all'] as const
export type ReadKind = (typeof READ_KINDS)[number]
export const MOUSE_BUTTONS = ['left', 'right', 'middle'] as const
export type MouseButton = (typeof MOUSE_BUTTONS)[number]
const MODIFIER_NAMES = new Set(['shift', 'ctrl', 'control', 'alt', 'option', 'meta', 'command', 'cmd'])

type WaitStep =
  | { do: 'wait'; text: string }
  | { do: 'wait'; on: string }
  | { do: 'wait'; url: string }
  | { do: 'wait'; ms: number }

/** A validated step ready to execute on the native Canvas browser. */
export type BrowserStep =
  | { do: 'open'; url: string }
  | { do: 'read'; what?: ReadKind; within?: string }
  | { do: 'click'; on?: string; x?: number; y?: number; button?: MouseButton; clicks?: number; modifiers?: string[] }
  | { do: 'dblclick' | 'rightclick'; on?: string; x?: number; y?: number; modifiers?: string[] }
  | { do: 'hover'; on?: string; x?: number; y?: number }
  | { do: 'fill'; on: string; text: string }
  | { do: 'type'; on?: string; text: string }
  | { do: 'drag'; on?: string; to?: string; x?: number; y?: number; toX?: number; toY?: number }
  | { do: 'upload'; on: string }
  | { do: 'press'; key: string; repeat?: number; delayMs?: number; holdMs?: number }
  | { do: 'select'; on: string; option: string }
  | { do: 'scroll'; by?: number; dx?: number; to?: string; x?: number; y?: number }
  | WaitStep
  | { do: 'back' | 'forward' | 'reload' }
  | { do: 'screenshot'; annotate?: boolean }
  | { do: 'console' | 'close' }
  | { do: 'signin'; item?: string; submit?: boolean }
  | { do: 'handoff' }
  | { do: 'help' }

interface TypedStep {
  do: Verb
  url?: string
  on?: string
  text?: string
  key?: string
  repeat?: number
  delayMs?: number
  holdMs?: number
  option?: string
  what?: string
  within?: string
  by?: number
  dx?: number
  to?: string
  x?: number
  y?: number
  toX?: number
  toY?: number
  button?: string
  clicks?: number
  modifiers?: string[]
  ms?: number
  annotate?: boolean
  item?: string
  submit?: boolean
}

type Field = Exclude<keyof TypedStep, 'do'>

const FIELDS: Record<Verb, { needs?: readonly Field[]; takes?: readonly Field[] }> = {
  open: { needs: ['url'] },
  read: { takes: ['what', 'within'] },
  click: { takes: ['on', 'x', 'y', 'button', 'clicks', 'modifiers'] },
  dblclick: { takes: ['on', 'x', 'y', 'modifiers'] },
  rightclick: { takes: ['on', 'x', 'y', 'modifiers'] },
  fill: { needs: ['on', 'text'] },
  type: { needs: ['text'], takes: ['on'] },
  drag: { takes: ['on', 'to', 'x', 'y', 'toX', 'toY'] },
  upload: { needs: ['on'] },
  press: { needs: ['key'], takes: ['repeat', 'delayMs', 'holdMs'] },
  select: { needs: ['on', 'option'] },
  hover: { takes: ['on', 'x', 'y'] },
  scroll: { takes: ['by', 'dx', 'to', 'x', 'y'] },
  wait: { takes: ['text', 'on', 'url', 'ms'] },
  back: {},
  forward: {},
  reload: {},
  screenshot: { takes: ['annotate'] },
  console: {},
  signin: { takes: ['item', 'submit'] },
  close: {},
  handoff: {},
  help: {},
}

const TEXT_FIELDS: readonly string[] = ['url', 'on', 'text', 'key', 'option', 'what', 'within', 'to', 'button', 'item']
const BOOL_FIELDS: readonly string[] = ['annotate', 'submit']
const NUMBER_FIELDS: readonly string[] = ['x', 'y', 'toX', 'toY']
const INT_FIELDS: readonly string[] = ['by', 'dx', 'ms', 'clicks', 'repeat', 'delayMs', 'holdMs']
const STEP_FIELDS: readonly string[] = ['do', ...TEXT_FIELDS, ...BOOL_FIELDS, ...NUMBER_FIELDS, ...INT_FIELDS, 'modifiers']
const WAIT_KINDS = ['text', 'on', 'url', 'ms'] as const

export const LIMITS = {
  steps: 50,
  waitMs: 60_000,
} as const

const quote = (name: unknown): string => JSON.stringify(name)
const list = (names: readonly string[]): string => names.map((name) => `\`${name}\``).join(' and ')

type Say = (problem: string) => string

/** The address `open` goes to: http or https, with a host, no sign-in in it, and never Hobkin's own window. */
export function pageUrl(address: string, refused: readonly string[] = []): string {
  let url: URL
  try {
    url = new URL(address)
  } catch {
    throw Error(`${quote(address)} is not a web address. Write it in full, such as http://localhost:3000.`)
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw Error('The browser opens only http and https addresses, written in full, such as http://localhost:3000.')
  }
  if (!url.hostname) throw Error('That address has no host.')
  if (url.username || url.password) throw Error('The browser does not take an address with a sign-in in it.')
  if (isRefusedPlace(address, refused)) throw Error(OWN_WINDOW_REFUSAL)
  return address
}

function checkTarget(value: string, field: string, say: Say): void {
  if (!value.startsWith('css:')) return

  const selector = value.slice(4).trim()
  if (!selector) throw Error(say(`\`${field}\` has css: with no selector after it`))
  if (selector.startsWith('-')) throw Error(say(`the selector in \`${field}\` cannot start with -`))
  if (/^\d+$/.test(selector)) throw Error(say(`\`${field}\` has css: and only digits, which is a number and not a selector`))
}

function checkFields(step: Record<string, unknown>, verb: Verb, say: Say): string[] {
  const { needs = [], takes = [] } = FIELDS[verb]
  const given = Object.keys(step).filter((key) => key !== 'do' && step[key] !== undefined)

  const unknown = given.filter((key) => !STEP_FIELDS.includes(key))
  if (unknown.length) throw Error(say(`unknown field ${list(unknown)}`))

  const missing = needs.filter((key) => !given.includes(key))
  if (missing.length) throw Error(say(`${verb} needs ${list(needs)}`))

  const used: readonly string[] = [...needs, ...takes]
  const unused = given.filter((key) => !used.includes(key))
  if (unused.length) throw Error(say(`${verb} does not use ${list(unused)}`))

  return given
}

function checkTypes(step: Record<string, unknown>, verb: Verb, given: readonly string[], say: Say): void {
  for (const key of given) {
    const value = step[key]

    if (TEXT_FIELDS.includes(key)) {
      if (typeof value !== 'string') throw Error(say(`\`${key}\` is text`))
      const clearsField = verb === 'fill' && key === 'text'
      if (!value.trim() && !clearsField) throw Error(say(`\`${key}\` is empty`))
    } else if (BOOL_FIELDS.includes(key)) {
      if (typeof value !== 'boolean') throw Error(say(`\`${key}\` is true or false`))
    } else if (NUMBER_FIELDS.includes(key)) {
      if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
        throw Error(say(`\`${key}\` is a non-negative number`))
      }
    } else if (key === 'modifiers') {
      if (!Array.isArray(value) || !value.every((entry) => typeof entry === 'string' && MODIFIER_NAMES.has(entry.toLowerCase()))) {
        throw Error(say('`modifiers` is a list of shift, ctrl, alt, or meta'))
      }
    } else if (!Number.isInteger(value)) {
      throw Error(say(`\`${key}\` is a whole number`))
    }
  }
}

function checkRules(step: TypedStep, say: Say, refused: readonly string[]): void {
  if (step.on !== undefined) checkTarget(step.on, 'on', say)
  if (step.to !== undefined) checkTarget(step.to, 'to', say)

  const kinds: readonly string[] = READ_KINDS
  if (step.what !== undefined && !kinds.includes(step.what)) throw Error(say(`\`what\` is one of ${READ_KINDS.join(', ')}`))
  if (step.within?.trim().startsWith('-')) throw Error(say('`within` is a CSS selector and cannot start with -'))

  const buttons: readonly string[] = MOUSE_BUTTONS
  if (step.button !== undefined && !buttons.includes(step.button)) {
    throw Error(say(`\`button\` is one of ${MOUSE_BUTTONS.join(', ')}`))
  }
  if (step.clicks !== undefined && (step.clicks < 1 || step.clicks > 3)) {
    throw Error(say('`clicks` is 1, 2 or 3'))
  }
  if (step.repeat !== undefined && (step.repeat < 1 || step.repeat > 30)) {
    throw Error(say('`repeat` is from 1 to 30'))
  }
  if (step.delayMs !== undefined && (step.delayMs < 0 || step.delayMs > 500)) {
    throw Error(say('`delayMs` is from 0 to 500'))
  }
  if (step.holdMs !== undefined && (step.holdMs < 0 || step.holdMs > 2000)) {
    throw Error(say('`holdMs` is from 0 to 2000'))
  }

  if (step.do === 'open' && step.url !== undefined) {
    try {
      pageUrl(step.url, refused)
    } catch (error) {
      throw Error(say(error instanceof Error ? error.message : String(error)))
    }
  }

  if (step.do === 'click' || step.do === 'dblclick' || step.do === 'rightclick' || step.do === 'hover') {
    const hasCoords = step.x !== undefined || step.y !== undefined
    if (hasCoords && (step.x === undefined || step.y === undefined)) throw Error(say('give both `x` and `y`'))
    if (step.on !== undefined && hasCoords) throw Error(say(`${step.do} takes \`on\` or \`x\` and \`y\`, not both`))
    if (step.on === undefined && !hasCoords) throw Error(say(`${step.do} needs \`on\``))
  }

  if (step.do === 'drag') {
    const hasTarget = step.on !== undefined || step.to !== undefined
    const hasCoords = step.x !== undefined || step.y !== undefined || step.toX !== undefined || step.toY !== undefined
    if (hasTarget && hasCoords) throw Error(say('drag takes `on`/`to` or `x`/`y`/`toX`/`toY`, not both'))
    if (hasCoords) {
      if (step.x === undefined || step.y === undefined || step.toX === undefined || step.toY === undefined) {
        throw Error(say('coordinate drag needs `x`, `y`, `toX` and `toY`'))
      }
    } else if (step.on === undefined || step.to === undefined) {
      throw Error(say('drag needs `on` and `to`'))
    }
  }

  if (step.do === 'scroll') {
    if ((step.x !== undefined) !== (step.y !== undefined)) throw Error(say('give both `x` and `y`'))
    if ((step.by !== undefined || step.dx !== undefined) && step.to !== undefined) throw Error(say('scroll takes `by` or `to`, not both'))
    if (step.by === 0) throw Error(say('`by` is a number of pixels, not 0'))
  }

  if (step.do === 'wait') {
    const given = WAIT_KINDS.filter((key) => step[key] !== undefined)
    if (given.length !== 1) throw Error(say('wait needs exactly one of `text`, `on`, `url` or `ms`'))
    if (step.ms !== undefined && (step.ms < 0 || step.ms > LIMITS.waitMs)) throw Error(say(`\`ms\` is from 0 to ${LIMITS.waitMs}`))
    if (step.url?.startsWith('-')) throw Error(say('`url` is an address pattern such as **/dashboard'))
  }
}

function checkStep(given: unknown, at: string, refused: readonly string[]): BrowserStep {
  const say: Say = (problem) => `${at}${problem}`
  if (!given || typeof given !== 'object' || Array.isArray(given)) throw Error(say('a step is an object such as { do: "open", url }'))

  const step = given as Record<string, unknown>
  if (step.steps !== undefined) throw Error(say('a step cannot hold `steps` of its own'))

  const verb = VERBS.find((known) => known === step.do)
  if (!verb) throw Error(say(`\`do\` is one of ${VERBS.join(', ')}${step.do === undefined ? '' : `, not ${quote(step.do)}`}`))

  const fields = checkFields(step, verb, say)
  checkTypes(step, verb, fields, say)

  const givenFields = Object.fromEntries(fields.map((key) => [key, step[key]]))
  const typed = { do: verb, ...givenFields } as TypedStep
  checkRules(typed, say, refused)
  return typed as BrowserStep
}

/** Validates one step or a `steps` array in plain words before anything reaches the Canvas browser. */
export function browserSteps(input: unknown, refused: readonly string[] = []): BrowserStep[] {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw Error('The browser takes one step, such as { do: "open", url }, or { steps: [...] }.')
  }

  const given = input as Record<string, unknown>
  if (given.steps === undefined) return [checkStep(given, '', refused)]

  const beside = Object.keys(given).filter((key) => key !== 'steps' && given[key] !== undefined)
  if (beside.length) throw Error(`Give one step or \`steps\`, not both: ${list(beside)} is outside \`steps\`.`)
  if (!Array.isArray(given.steps) || !given.steps.length) throw Error('`steps` is a list of at least one step.')
  if (given.steps.length > LIMITS.steps) throw Error(`\`steps\` holds at most ${LIMITS.steps} steps.`)

  const steps = given.steps.map((step, index) => checkStep(step, `steps[${index}]: `, refused))
  if (steps.length > 1 && steps.some((step) => step.do === 'help')) throw Error('`help` is asked for on its own, not among other steps.')
  return steps
}

export function guideAnswer(guide: string): { result: { ok: true; text: string; steps: [{ do: 'help'; ok: true; text: string }] }; text: string } {
  return {
    result: { ok: true, text: guide, steps: [{ do: 'help', ok: true, text: guide }] },
    text: guide,
  }
}
