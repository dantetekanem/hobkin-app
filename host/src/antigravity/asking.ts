import { randomUUID } from 'node:crypto'
import { setTimeout as pause } from 'node:timers/promises'
import type { StepReply } from '#shared/protocol/question.ts'
import type { Ask, AskRequest } from '../questions.ts'

/**
 * Bridges Antigravity CLI's ACP permission requests (`session/request_permission`) and elicitation forms
 * (`elicitation/create`) to Hobkin's Question Sheet (`092-antigravity-cli`).
 */

export interface AntigravityAskingSetup {
  ask: Ask
  /** Who asks on the sheet: the run's title. */
  from: string
  answerWaitMs?: number
  retryMs?: number
  giveUpMs?: number
}

const ANSWER_WAIT_MS = 120_000

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const textOf = (value: unknown): string => (typeof value === 'string' ? value : '')
const bounded = (text: string, most: number) => (text.length > most ? `${text.slice(0, most - 1)}…` : text)

type Asked = { answer: string | { typed: string } | StepReply[] } | 'put off' | 'nobody' | 'withdrawn'

async function asked(setup: AntigravityAskingSetup, request: AskRequest, signal: AbortSignal): Promise<Asked> {
  const { retryMs = 2000, giveUpMs = 600_000 } = setup
  const until = Date.now() + giveUpMs
  for (;;) {
    if (signal.aborted) return 'withdrawn'
    let answer: Awaited<ReturnType<Ask>>
    try {
      answer = await setup.ask(request, signal)
    } catch {
      return 'nobody'
    }
    if (signal.aborted) return 'withdrawn'
    if (answer === null) return 'put off'
    if (answer !== undefined) return { answer }
    const left = until - Date.now()
    if (left <= 0) return 'nobody'
    try {
      await pause(Math.min(retryMs, left), undefined, { signal })
    } catch {
      return 'withdrawn'
    }
  }
}

interface PermissionOption {
  optionId: string
  name: string
  kind: string
}

function parseOptions(raw: unknown): PermissionOption[] {
  if (!Array.isArray(raw)) return []
  return raw
    .filter(isRecord)
    .map((opt) => ({
      optionId: textOf(opt.optionId),
      name: textOf(opt.name) || textOf(opt.optionId),
      kind: textOf(opt.kind),
    }))
    .filter((opt) => Boolean(opt.optionId))
}

function permissionQuestion(toolCall: Record<string, unknown>): { question: string; tldr?: string } {
  const rawInput = isRecord(toolCall.rawInput) ? toolCall.rawInput : {}
  const title = textOf(toolCall.title).trim()
  const kind = textOf(toolCall.kind)

  const cmd = textOf(rawInput.CommandLine) || textOf(rawInput.command)
  if (cmd) {
    return {
      question: `Run \`${bounded(cmd, 240)}\`?`,
      ...(title && title !== cmd ? { tldr: bounded(title, 100) } : {}),
    }
  }

  const path =
    textOf(rawInput.Path) ||
    textOf(rawInput.TargetFile) ||
    textOf(rawInput.path) ||
    (Array.isArray(toolCall.locations) && isRecord(toolCall.locations[0]) ? textOf(toolCall.locations[0].path) : '')
  if ((kind === 'edit' || kind === 'delete') && path) {
    return { question: `${kind === 'delete' ? 'Delete' : 'Change'} ${path}?` }
  }

  return { question: title ? `Allow ${bounded(title, 200)}?` : 'Allow Antigravity tool call?' }
}

const FILE_WRITES = new Set(['write_file', 'write_to_file'])
const FILE_EDITS = new Set(['edit_file', 'replace_file_content', 'multi_replace_file_content'])
const editPairs = [['Target', 'Replacement'], ['TargetContent', 'ReplacementContent'], ['oldText', 'newText']] as const

function editMetadata(key: string, value: unknown): boolean {
  if (key === 'Description' || key === 'Instruction' || key === 'CodeMarkdownLanguage') return typeof value === 'string'
  if (key === 'AllowMultiple') return typeof value === 'boolean'
  return (key === 'StartLine' || key === 'EndLine') && typeof value === 'number' && Number.isSafeInteger(value) && value >= 1
}

const fileEdit = (args: unknown): boolean => isRecord(args) && editPairs.some(([old, replacement]) =>
  typeof args[old] === 'string' && typeof args[replacement] === 'string'
  && Object.entries(args).every(([key, value]) => key === old || key === replacement || editMetadata(key, value)))

function fileWrite(args: Record<string, unknown>): boolean {
  const content = ['Content', 'content', 'CodeContent'].filter(key => Object.hasOwn(args, key))
  return content.length === 1 && typeof args[content[0]] === 'string'
    && !(args.Overwrite === true && args.Append === true)
    && Object.entries(args).every(([key, value]) => key === content[0] || (key === 'Description' && typeof value === 'string')
      || ((key === 'Overwrite' || key === 'Append') && typeof value === 'boolean'))
}

/** A permission request may describe its target several ways; they must all agree with the single native operation. */
export function allowBookkeepingEditOnce(
  params: Record<string, unknown>,
  canWriteBookkeepingFile: (path: unknown) => boolean,
): Record<string, unknown> | undefined {
  const call = params.toolCall
  if (!isRecord(call) || call.kind !== 'edit' || !isRecord(call.rawInput)) return
  const { Path, path, TargetFile, ...args } = call.rawInput
  const paths = [Path, path, TargetFile].filter(value => value !== undefined)
  if (paths.length !== 1 || typeof paths[0] !== 'string') return
  const target = paths[0]
  const isWrite = fileWrite(args)
  const isEdit = fileEdit(args) || ['Edits', 'ReplacementChunks'].some(key => {
    const edits = args[key]
    return Array.isArray(edits) && edits.length > 0 && edits.every(fileEdit)
      && Object.entries(args).every(([field, value]) => field === key || editMetadata(field, value))
  })
  if (!isWrite && !isEdit) return
  if (call.name != null && !(isWrite ? FILE_WRITES : FILE_EDITS).has(textOf(call.name))) return
  if (call.locations != null && (!Array.isArray(call.locations) || !call.locations.every(location => isRecord(location) && location.path === target))) return
  if (call.content != null && (!Array.isArray(call.content) || !call.content.every(item => isRecord(item) && item.type === 'diff' && item.path === target))) return
  if (!canWriteBookkeepingFile(target)) return

  const options = parseOptions(params.options)
  const [once, ...otherOnce] = options.filter(option => option.kind === 'allow_once')
  if (!once || otherOnce.length || options.filter(option => option.optionId === once.optionId).length !== 1) return
  return { outcome: { outcome: 'selected', optionId: once.optionId } }
}

/** Auto-approves an ACP `session/request_permission` request (used in bypassed durable / "Everything" modes). */
export function autoApproveAcpPermission(params: Record<string, unknown>): Record<string, unknown> {
  const options = parseOptions(params.options)
  const allow =
    options.find((o) => o.kind === 'allow_once') ??
    options.find((o) => o.kind === 'allow_always') ??
    options.find((o) => /allow/i.test(o.kind) || /allow/i.test(o.name)) ??
    options[0]
  return allow
    ? { outcome: { outcome: 'selected', optionId: allow.optionId } }
    : { outcome: { outcome: 'cancelled' } }
}

/**
 * Answers ACP `session/request_permission` on Hobkin's Question Sheet.
 * Returns the ACP `RequestPermissionResponse` (`{ outcome: { outcome: 'selected', optionId } | { outcome: 'cancelled' } }`).
 */
export async function answerAcpPermission(
  params: Record<string, unknown>,
  setup: AntigravityAskingSetup,
  signal: AbortSignal,
): Promise<Record<string, unknown>> {
  const toolCall = isRecord(params.toolCall) ? params.toolCall : {}
  const options = parseOptions(params.options)
  const allowOnce = options.find((o) => o.kind === 'allow_once') ?? options.find((o) => /allow/i.test(o.kind) || /allow/i.test(o.name))
  const allowAlways = options.find((o) => o.kind === 'allow_always')
  const rejectOpt = options.find((o) => o.kind === 'reject_once') ?? options.find((o) => /reject|deny/i.test(o.kind) || /deny|reject/i.test(o.name))

  const choices = options.length
    ? [
        ...(allowOnce ? [{ value: allowOnce.optionId, label: allowOnce.name || 'Allow' }] : []),
        ...(allowAlways ? [{ value: allowAlways.optionId, label: allowAlways.name || 'Always allow' }] : []),
        ...(rejectOpt ? [{ value: rejectOpt.optionId, label: rejectOpt.name || "Don't allow" }] : []),
      ]
    : [
        { value: 'allow', label: 'Allow' },
        { value: 'deny', label: "Don't allow" },
      ]

  // Fallback if ACP provided custom option kinds not matched above.
  if (choices.length === 0) {
    for (const opt of options.slice(0, 4)) choices.push({ value: opt.optionId, label: opt.name })
  }

  const { question, tldr } = permissionQuestion(toolCall)
  const reply = await asked(
    setup,
    {
      question,
      choices,
      other: false,
      from: setup.from,
      ...(tldr ? { tldr } : {}),
      waitMs: setup.answerWaitMs ?? ANSWER_WAIT_MS,
      requestId: randomUUID(),
    },
    signal,
  )

  if (reply === 'withdrawn') return { outcome: { outcome: 'cancelled' } }
  if (reply === 'put off' || reply === 'nobody' || Array.isArray(reply.answer)) {
    return rejectOpt
      ? { outcome: { outcome: 'selected', optionId: rejectOpt.optionId } }
      : { outcome: { outcome: 'cancelled' } }
  }
  if (typeof reply.answer === 'string' && options.some((o) => o.optionId === reply.answer)) {
    return { outcome: { outcome: 'selected', optionId: reply.answer } }
  }
  return rejectOpt
    ? { outcome: { outcome: 'selected', optionId: rejectOpt.optionId } }
    : { outcome: { outcome: 'cancelled' } }
}

interface SchemaOption {
  value: string
  label: string
  description: string
}

/** Extracts labeled choices from JSON Schema `oneOf` / `anyOf` (`{ const, title, description }`) or `enum`. */
function schemaOptions(node: Record<string, unknown>): SchemaOption[] {
  const branches = Array.isArray(node.oneOf) ? node.oneOf : Array.isArray(node.anyOf) ? node.anyOf : null
  if (branches) {
    const out: SchemaOption[] = []
    for (const item of branches) {
      if (!isRecord(item)) continue
      const val = typeof item.const === 'string' || typeof item.const === 'number' ? String(item.const) : ''
      const title = textOf(item.title).trim() || val
      if (!val) continue
      out.push({ value: val, label: title, description: textOf(item.description).trim() })
    }
    if (out.length > 0) return out
  }
  if (Array.isArray(node.enum)) {
    const out: SchemaOption[] = []
    for (const v of node.enum) {
      if (typeof v !== 'string' && typeof v !== 'number') continue
      const s = String(v)
      out.push({ value: s, label: s, description: '' })
    }
    return out
  }
  return []
}

/**
 * Answers ACP `elicitation/create` (`{ message, requestedSchema }`) on Hobkin's Question Sheet.
 * Supports Antigravity's `ask_question` format (`oneOf` single-select, `array` + `items.anyOf` multi-select,
 * and paired `<key>_other` free-form fields) as well as standard JSON Schema `enum`, `boolean`, and text fields.
 */
export async function answerAcpElicitation(
  params: Record<string, unknown>,
  setup: AntigravityAskingSetup,
  signal: AbortSignal,
): Promise<Record<string, unknown>> {
  const message = textOf(params.message).trim() || 'Antigravity has a question for you.'
  const schema = isRecord(params.requestedSchema) ? params.requestedSchema : {}
  const propMap = isRecord(schema.properties) ? schema.properties : {}
  const rawProps = Object.entries(propMap).filter((e): e is [string, Record<string, unknown>] => isRecord(e[1]))

  // Antigravity's `ask_question` pairs each `qN` with a companion `qN_other` string field for free-form replies.
  // Fold `<key>_other` into the parent step's `other: true` input instead of showing a duplicate step.
  const otherKeys = new Set<string>()
  for (const [key] of rawProps) {
    if (key.endsWith('_other')) {
      const base = key.slice(0, -'_other'.length)
      if (base && isRecord(propMap[base])) otherKeys.add(key)
    }
  }
  const props = rawProps.filter(([key]) => !otherKeys.has(key))

  if (props.length === 0) {
    const reply = await asked(
      setup,
      {
        question: message,
        choices: [{ value: 'accept', label: 'Accept' }, { value: 'decline', label: 'Decline' }],
        other: true,
        from: setup.from,
        waitMs: setup.answerWaitMs ?? ANSWER_WAIT_MS,
        requestId: randomUUID(),
      },
      signal,
    )
    if (reply === 'withdrawn' || reply === 'put off' || reply === 'nobody') return { action: 'cancel' }
    if (typeof reply.answer === 'string' && reply.answer === 'decline') return { action: 'decline' }
    return { action: 'accept', content: typeof reply.answer === 'object' && !Array.isArray(reply.answer) ? { response: reply.answer.typed } : {} }
  }

  const steps = props.slice(0, 8).map(([key, prop]) => {
    const otherKey = otherKeys.has(`${key}_other`) ? `${key}_other` : null
    const isArray = prop.type === 'array'
    const isBool = prop.type === 'boolean'
    const itemNode = isArray && isRecord(prop.items) ? prop.items : prop
    const opts = schemaOptions(itemNode)

    const choices = opts.length
      ? opts
      : isBool
        ? [
            { value: '1', label: 'Yes', description: '' },
            { value: '2', label: 'No', description: '' },
          ]
        : []

    const title = textOf(prop.title).trim()
    const description = textOf(prop.description).trim()
    const question = title || description || key
    const header = title && description && title !== description ? title : /^q\d+$/i.test(key) ? '' : key

    return {
      key,
      otherKey,
      prop,
      isArray,
      isBool,
      hasOptions: opts.length > 0,
      step: {
        question,
        header,
        choices,
        ...(isArray ? { multiple: true as const } : {}),
        other: true,
      },
    }
  })

  const first = steps[0]!.step
  const waitMs = setup.answerWaitMs ?? ANSWER_WAIT_MS
  const reply = await asked(
    setup,
    {
      question: first.question,
      choices: first.choices.map(({ value, label }) => ({ value, label })),
      other: true,
      from: setup.from,
      tldr: bounded(message, 100),
      steps: steps.map((s) => s.step),
      waitMs: waitMs * steps.length,
      requestId: randomUUID(),
    },
    signal,
  )

  if (reply === 'withdrawn' || reply === 'put off' || reply === 'nobody' || !Array.isArray(reply.answer)) {
    return { action: 'cancel' }
  }

  const content: Record<string, unknown> = {}
  for (let i = 0; i < steps.length; i++) {
    const meta = steps[i]!
    const given = reply.answer[i]
    if (!given) continue

    if ('values' in given && Array.isArray(given.values)) {
      if (given.values.length > 0) content[meta.key] = given.values
      if ('typed' in given && given.typed) {
        if (meta.otherKey) content[meta.otherKey] = given.typed
        else if (meta.isArray) content[meta.key] = [...given.values, given.typed]
        else content[meta.key] = given.typed
      }
    } else if ('value' in given && given.value) {
      if (meta.isBool) content[meta.key] = given.value === '1'
      else if (meta.isArray) content[meta.key] = [given.value]
      else content[meta.key] = given.value
    } else if ('typed' in given && given.typed) {
      if (meta.otherKey) {
        content[meta.otherKey] = given.typed
      } else if (meta.prop.type === 'number' || meta.prop.type === 'integer') {
        const num = Number(given.typed)
        content[meta.key] = Number.isFinite(num) ? num : given.typed
      } else if (meta.isArray) {
        content[meta.key] = [given.typed]
      } else {
        content[meta.key] = given.typed
      }
    }
  }
  return { action: 'accept', content }
}
