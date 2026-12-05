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

/**
 * Answers ACP `elicitation/create` (`{ message, requestedSchema }`) on Hobkin's Question Sheet.
 * Maps object schema properties (enums, booleans, strings) into Question Sheet steps.
 */
export async function answerAcpElicitation(
  params: Record<string, unknown>,
  setup: AntigravityAskingSetup,
  signal: AbortSignal,
): Promise<Record<string, unknown>> {
  const message = textOf(params.message).trim() || 'Antigravity has a question for you.'
  const schema = isRecord(params.requestedSchema) ? params.requestedSchema : {}
  const props = isRecord(schema.properties) ? Object.entries(schema.properties).filter((e): e is [string, Record<string, unknown>] => isRecord(e[1])) : []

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

  const steps = props.slice(0, 6).map(([key, prop]) => {
    const enumValues = Array.isArray(prop.enum) ? prop.enum.filter((v): v is string => typeof v === 'string') : []
    const isBool = prop.type === 'boolean'
    const choices = enumValues.length
      ? enumValues.map((v, i) => ({ value: String(i + 1), label: v, description: '' }))
      : isBool
        ? [{ value: '1', label: 'Yes', description: '' }, { value: '2', label: 'No', description: '' }]
        : []
    return {
      key,
      prop,
      enumValues,
      isBool,
      step: {
        question: textOf(prop.description) || textOf(prop.title) || key,
        header: textOf(prop.title) || key,
        choices,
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
    if ('typed' in given && given.typed) {
      content[meta.key] = meta.prop.type === 'number' || meta.prop.type === 'integer' ? Number(given.typed) || given.typed : given.typed
    } else if ('value' in given && given.value) {
      if (meta.isBool) content[meta.key] = given.value === '1'
      else if (meta.enumValues.length) content[meta.key] = meta.enumValues[Number(given.value) - 1] ?? given.value
      else content[meta.key] = given.value
    }
  }
  return { action: 'accept', content }
}
