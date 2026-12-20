import { isRefusedPlace, OWN_WINDOW_REFUSAL } from './places.ts'

/**
 * Pure validation for native Canvas browser steps. Rejects unknown verbs, invalid fields, non-http(s) URLs,
 * embedded credentials, and Hobkin's own window addresses before anything reaches the shell.
 */

export const VERBS = [
  'open', 'read', 'click', 'dblclick', 'rightclick', 'fill', 'type', 'drag', 'upload', 'drop', 'paste',
  'check', 'uncheck', 'press', 'select', 'hover', 'scroll', 'wait', 'back', 'forward', 'reload',
  'screenshot', 'pdf', 'console', 'dialog', 'downloads', 'zoom', 'find', 'pages', 'signin', 'close',
  'handoff', 'help',
] as const
export type Verb = (typeof VERBS)[number]
export const READ_KINDS = ['elements', 'text', 'all'] as const
export type ReadKind = (typeof READ_KINDS)[number]
export const MOUSE_BUTTONS = ['left', 'right', 'middle'] as const
export type MouseButton = (typeof MOUSE_BUTTONS)[number]
export const DRAG_POSITIONS = ['center', 'top', 'bottom', 'left', 'right'] as const
export type DragPosition = (typeof DRAG_POSITIONS)[number]
export const DRAG_MODES = ['auto', 'native', 'html5'] as const
export type DragMode = (typeof DRAG_MODES)[number]
export const DIALOG_ACTIONS = ['status', 'accept', 'dismiss'] as const
export type DialogAction = (typeof DIALOG_ACTIONS)[number]
export const ZOOM_ACTIONS = ['in', 'out', 'reset', 'status'] as const
export type ZoomAction = (typeof ZOOM_ACTIONS)[number]
export const FIND_DIRECTIONS = ['next', 'prev'] as const
export type FindDirection = (typeof FIND_DIRECTIONS)[number]
export const PAGES_ACTIONS = ['list', 'focus', 'close'] as const
export type PagesAction = (typeof PAGES_ACTIONS)[number]
const MODIFIER_NAMES = new Set(['shift', 'ctrl', 'control', 'alt', 'option', 'meta', 'command', 'cmd'])

type WaitStep =
  | { do: 'wait'; text: string }
  | { do: 'wait'; on: string }
  | { do: 'wait'; url: string }
  | { do: 'wait'; ms: number }

/** A validated step ready to execute on the native Canvas browser. */
export type BrowserStep =
  | { do: 'open'; url?: string; file?: string }
  | { do: 'read'; what?: ReadKind; within?: string }
  | { do: 'click'; on?: string; x?: number; y?: number; button?: MouseButton; clicks?: number; modifiers?: string[] }
  | { do: 'dblclick' | 'rightclick'; on?: string; x?: number; y?: number; modifiers?: string[] }
  | { do: 'hover'; on?: string; x?: number; y?: number }
  | { do: 'fill'; on: string; text: string }
  | { do: 'type'; on?: string; text: string }
  | {
      do: 'drag'
      on?: string
      to?: string
      x?: number
      y?: number
      toX?: number
      toY?: number
      dx?: number
      dy?: number
      position?: DragPosition
      dragSteps?: number
      mode?: DragMode
    }
  | { do: 'upload'; on?: string; files?: string[]; directory?: boolean }
  | { do: 'drop'; on?: string; x?: number; y?: number; files: string[]; directory?: boolean }
  | { do: 'paste'; on?: string; text?: string; files?: string[] }
  | { do: 'check' | 'uncheck'; on: string }
  | { do: 'press'; key: string; repeat?: number; delayMs?: number; holdMs?: number }
  | { do: 'select'; on: string; option?: string; options?: string[] }
  | { do: 'scroll'; by?: number; dx?: number; to?: string; x?: number; y?: number }
  | WaitStep
  | { do: 'back' | 'forward' | 'reload' }
  | { do: 'screenshot'; annotate?: boolean; full?: boolean; on?: string }
  | { do: 'pdf'; path?: string }
  | { do: 'console' | 'close' }
  | { do: 'dialog'; action?: DialogAction; text?: string }
  | { do: 'downloads'; wait?: boolean; timeoutMs?: number }
  | { do: 'zoom'; action?: ZoomAction; level?: number }
  | { do: 'find'; text?: string; direction?: FindDirection; caseSensitive?: boolean; clear?: boolean }
  | { do: 'pages'; action?: PagesAction; id?: string }
  | { do: 'signin'; item?: string; submit?: boolean }
  | { do: 'handoff' }
  | { do: 'help' }

interface TypedStep {
  do: Verb
  url?: string
  file?: string
  path?: string
  on?: string
  text?: string
  key?: string
  repeat?: number
  delayMs?: number
  holdMs?: number
  option?: string
  options?: string[]
  files?: string[]
  directory?: boolean
  what?: string
  within?: string
  by?: number
  dx?: number
  dy?: number
  to?: string
  x?: number
  y?: number
  toX?: number
  toY?: number
  position?: string
  dragSteps?: number
  mode?: string
  button?: string
  clicks?: number
  modifiers?: string[]
  ms?: number
  annotate?: boolean
  full?: boolean
  action?: string
  wait?: boolean
  timeoutMs?: number
  level?: number
  direction?: string
  caseSensitive?: boolean
  clear?: boolean
  id?: string
  item?: string
  submit?: boolean
}

type Field = Exclude<keyof TypedStep, 'do'>

const FIELDS: Record<Verb, { needs?: readonly Field[]; takes?: readonly Field[] }> = {
  open: { takes: ['url', 'file'] },
  read: { takes: ['what', 'within'] },
  click: { takes: ['on', 'x', 'y', 'button', 'clicks', 'modifiers'] },
  dblclick: { takes: ['on', 'x', 'y', 'modifiers'] },
  rightclick: { takes: ['on', 'x', 'y', 'modifiers'] },
  fill: { needs: ['on', 'text'] },
  type: { needs: ['text'], takes: ['on'] },
  drag: { takes: ['on', 'to', 'x', 'y', 'toX', 'toY', 'dx', 'dy', 'position', 'dragSteps', 'mode'] },
  upload: { takes: ['on', 'files', 'directory'] },
  drop: { needs: ['files'], takes: ['on', 'x', 'y', 'directory'] },
  paste: { takes: ['on', 'text', 'files'] },
  check: { needs: ['on'] },
  uncheck: { needs: ['on'] },
  press: { needs: ['key'], takes: ['repeat', 'delayMs', 'holdMs'] },
  select: { needs: ['on'], takes: ['option', 'options'] },
  hover: { takes: ['on', 'x', 'y'] },
  scroll: { takes: ['by', 'dx', 'to', 'x', 'y'] },
  wait: { takes: ['text', 'on', 'url', 'ms'] },
  back: {},
  forward: {},
  reload: {},
  screenshot: { takes: ['annotate', 'full', 'on'] },
  pdf: { takes: ['path'] },
  console: {},
  dialog: { takes: ['action', 'text'] },
  downloads: { takes: ['wait', 'timeoutMs'] },
  zoom: { takes: ['action', 'level'] },
  find: { takes: ['text', 'direction', 'caseSensitive', 'clear'] },
  pages: { takes: ['action', 'id'] },
  signin: { takes: ['item', 'submit'] },
  close: {},
  handoff: {},
  help: {},
}

const TEXT_FIELDS: readonly string[] = [
  'url', 'file', 'path', 'on', 'text', 'key', 'option', 'what', 'within', 'to',
  'button', 'item', 'position', 'mode', 'action', 'direction', 'id',
]
const BOOL_FIELDS: readonly string[] = ['annotate', 'full', 'submit', 'directory', 'wait', 'caseSensitive', 'clear']
const NONNEG_NUMBER_FIELDS: readonly string[] = ['x', 'y', 'toX', 'toY', 'level']
const SIGNED_NUMBER_FIELDS: readonly string[] = ['dx', 'dy']
const INT_FIELDS: readonly string[] = ['by', 'ms', 'clicks', 'repeat', 'delayMs', 'holdMs', 'dragSteps', 'timeoutMs']
const STRING_LIST_FIELDS: readonly string[] = ['modifiers', 'files', 'options']
const STEP_FIELDS: readonly string[] = [
  'do', ...TEXT_FIELDS, ...BOOL_FIELDS, ...NONNEG_NUMBER_FIELDS, ...SIGNED_NUMBER_FIELDS,
  ...INT_FIELDS, ...STRING_LIST_FIELDS,
]
const WAIT_KINDS = ['text', 'on', 'url', 'ms'] as const

export const LIMITS = {
  steps: 50,
  waitMs: 60_000,
  files: 50,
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

function checkLocalPath(value: string, field: string, say: Say): void {
  const trimmed = value.trim()
  if (!trimmed || trimmed.includes('\0')) throw Error(say(`\`${field}\` must be a valid file path`))
  if (!trimmed.startsWith('/') && !trimmed.startsWith('~/') && trimmed !== '~' && !/^file:\/\//i.test(trimmed)) {
    throw Error(say(`\`${field}\` must be an absolute path (or start with ~/)`))
  }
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
      const allowEmpty = (verb === 'fill' && key === 'text') || (verb === 'dialog' && key === 'text')
      if (!value.trim() && !allowEmpty) throw Error(say(`\`${key}\` is empty`))
    } else if (BOOL_FIELDS.includes(key)) {
      if (typeof value !== 'boolean') throw Error(say(`\`${key}\` is true or false`))
    } else if (NONNEG_NUMBER_FIELDS.includes(key)) {
      if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
        throw Error(say(`\`${key}\` is a non-negative number`))
      }
    } else if (SIGNED_NUMBER_FIELDS.includes(key)) {
      if (verb === 'scroll') {
        if (!Number.isInteger(value)) throw Error(say(`\`${key}\` is a whole number`))
      } else if (typeof value !== 'number' || !Number.isFinite(value)) {
        throw Error(say(`\`${key}\` is a finite number`))
      }
    } else if (key === 'modifiers') {
      if (!Array.isArray(value) || !value.every((entry) => typeof entry === 'string' && MODIFIER_NAMES.has(entry.toLowerCase()))) {
        throw Error(say('`modifiers` is a list of shift, ctrl, alt, or meta'))
      }
    } else if (key === 'files') {
      if (!Array.isArray(value) || !value.length || !value.every((entry) => typeof entry === 'string' && entry.trim().length > 0)) {
        throw Error(say('`files` is a non-empty list of file paths'))
      }
      if (value.length > LIMITS.files) throw Error(say(`\`files\` holds at most ${LIMITS.files} paths`))
      for (const item of value) checkLocalPath(item, 'files', say)
    } else if (key === 'options') {
      if (!Array.isArray(value) || !value.length || !value.every((entry) => typeof entry === 'string' && entry.trim().length > 0)) {
        throw Error(say('`options` is a non-empty list of option labels or values'))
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
  if (step.dragSteps !== undefined && (step.dragSteps < 2 || step.dragSteps > 60)) {
    throw Error(say('`dragSteps` is from 2 to 60'))
  }
  if (step.timeoutMs !== undefined && (step.timeoutMs < 100 || step.timeoutMs > LIMITS.waitMs)) {
    throw Error(say(`\`timeoutMs\` is from 100 to ${LIMITS.waitMs}`))
  }

  if (step.do === 'open') {
    if ((step.url !== undefined) === (step.file !== undefined)) {
      throw Error(say('open needs either `url` or `file`'))
    }
    if (step.url !== undefined) {
      try {
        pageUrl(step.url, refused)
      } catch (error) {
        throw Error(say(error instanceof Error ? error.message : String(error)))
      }
    }
    if (step.file !== undefined) checkLocalPath(step.file, 'file', say)
  }

  if (step.do === 'click' || step.do === 'dblclick' || step.do === 'rightclick' || step.do === 'hover') {
    const hasCoords = step.x !== undefined || step.y !== undefined
    if (hasCoords && (step.x === undefined || step.y === undefined)) throw Error(say('give both `x` and `y`'))
    if (step.on !== undefined && hasCoords) throw Error(say(`${step.do} takes \`on\` or \`x\` and \`y\`, not both`))
    if (step.on === undefined && !hasCoords) throw Error(say(`${step.do} needs \`on\``))
  }

  if (step.do === 'upload') {
    if (step.on === undefined && (!step.files || !step.files.length)) {
      throw Error(say('upload needs `on` or `files`'))
    }
  }

  if (step.do === 'drop') {
    const hasCoords = step.x !== undefined || step.y !== undefined
    if (hasCoords && (step.x === undefined || step.y === undefined)) throw Error(say('give both `x` and `y`'))
    if (step.on !== undefined && hasCoords) throw Error(say('drop takes `on` or `x` and `y`, not both'))
    if (step.on === undefined && !hasCoords) throw Error(say('drop needs `on` or `x` and `y`'))
  }

  if (step.do === 'paste') {
    if (step.text === undefined && (!step.files || !step.files.length)) {
      throw Error(say('paste needs `text` or `files`'))
    }
  }

  if (step.do === 'select') {
    if ((step.option !== undefined) === (step.options !== undefined)) {
      throw Error(say('select needs either `option` or `options`'))
    }
  }

  if (step.do === 'drag') {
    const positions: readonly string[] = DRAG_POSITIONS
    if (step.position !== undefined && !positions.includes(step.position)) {
      throw Error(say(`\`position\` is one of ${DRAG_POSITIONS.join(', ')}`))
    }
    const modes: readonly string[] = DRAG_MODES
    if (step.mode !== undefined && !modes.includes(step.mode)) {
      throw Error(say(`\`mode\` is one of ${DRAG_MODES.join(', ')}`))
    }
    const hasStartCoords = step.x !== undefined || step.y !== undefined
    const hasEndCoords = step.toX !== undefined || step.toY !== undefined
    const hasOffset = step.dx !== undefined || step.dy !== undefined
    if (hasStartCoords && (step.x === undefined || step.y === undefined)) throw Error(say('give both `x` and `y`'))
    if (hasEndCoords && (step.toX === undefined || step.toY === undefined)) throw Error(say('give both `toX` and `toY`'))
    if (step.on !== undefined && hasStartCoords) throw Error(say('drag takes `on` or `x`/`y` as start, not both'))
    if (step.on === undefined && !hasStartCoords) throw Error(say('drag needs `on` or `x`/`y`'))
    const destModes = [step.to !== undefined, hasEndCoords, hasOffset].filter(Boolean).length
    if (destModes !== 1) {
      throw Error(say('drag needs one destination: `to`, `toX`/`toY`, or `dx`/`dy`'))
    }
    if (hasStartCoords && !hasEndCoords) {
      throw Error(say('coordinate drag needs `x`, `y`, `toX` and `toY`'))
    }
  }

  if (step.do === 'scroll') {
    if ((step.x !== undefined) !== (step.y !== undefined)) throw Error(say('give both `x` and `y`'))
    if ((step.by !== undefined || step.dx !== undefined) && step.to !== undefined) throw Error(say('scroll takes `by` or `to`, not both'))
    if (step.by === 0) throw Error(say('`by` is a number of pixels, not 0'))
  }

  if (step.do === 'screenshot') {
    if (step.full && step.on !== undefined) throw Error(say('screenshot takes `full` or `on`, not both'))
    if (step.annotate && (step.full || step.on !== undefined)) throw Error(say('`annotate` works on viewport screenshots without `full` or `on`'))
  }

  if (step.do === 'pdf' && step.path !== undefined) {
    checkLocalPath(step.path, 'path', say)
  }

  if (step.do === 'dialog') {
    const actions: readonly string[] = DIALOG_ACTIONS
    if (step.action !== undefined && !actions.includes(step.action)) {
      throw Error(say(`\`action\` is one of ${DIALOG_ACTIONS.join(', ')}`))
    }
  }

  if (step.do === 'zoom') {
    const actions: readonly string[] = ZOOM_ACTIONS
    if (step.action !== undefined && !actions.includes(step.action)) {
      throw Error(say(`\`action\` is one of ${ZOOM_ACTIONS.join(', ')}`))
    }
    if (step.action !== undefined && step.level !== undefined) {
      throw Error(say('zoom takes `action` or `level`, not both'))
    }
    if (step.level !== undefined && (step.level < 0.25 || step.level > 3)) {
      throw Error(say('`level` is from 0.25 to 3'))
    }
  }

  if (step.do === 'find') {
    const dirs: readonly string[] = FIND_DIRECTIONS
    if (step.direction !== undefined && !dirs.includes(step.direction)) {
      throw Error(say(`\`direction\` is one of ${FIND_DIRECTIONS.join(', ')}`))
    }
    if (!step.clear && step.text === undefined) {
      throw Error(say('find needs `text` or `clear: true`'))
    }
  }

  if (step.do === 'pages') {
    const actions: readonly string[] = PAGES_ACTIONS
    if (step.action !== undefined && !actions.includes(step.action)) {
      throw Error(say(`\`action\` is one of ${PAGES_ACTIONS.join(', ')}`))
    }
    if ((step.action === 'focus' || step.action === 'close') && !step.id) {
      throw Error(say(`pages ${step.action} needs \`id\``))
    }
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
