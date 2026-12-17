import { randomUUID } from 'node:crypto'
import { setTimeout as pause } from 'node:timers/promises'
import type { StepReply } from '#shared/protocol/question.ts'
import type { Ask, AskRequest } from '../questions.ts'

/**
 * What Claude Code would ask the user, asked on the host's question sheet (`033-claude-code-agents`). Claude sends a
 * `can_use_tool` request for each: for AskUserQuestion, the questions it wants answered, and for any other tool, a
 * permission prompt. The answer goes back as Claude's permission result.
 */

/** A `can_use_tool` request's body, as Claude Code sends it. */
export interface ToolRequest {
  tool_name: string
  input: Record<string, unknown>
  tool_use_id?: string
  display_name?: string
  description?: string
  [key: string]: unknown
}

/** Claude's permission result. `updatedInput` carries AskUserQuestion's answers. */
export type PermissionReply = { behavior: 'allow'; updatedInput: Record<string, unknown> } | { behavior: 'deny'; message: string }

export interface AskingSetup {
  ask: Ask
  /** Who asks on the sheet: the run's title. */
  from: string
  /** Exact bookkeeping files bound to this live run by the runtime. */
  canWriteBookkeepingFile?: (path: unknown) => boolean
  /** How long a question stays up on the sheet before it counts as put off. */
  answerWaitMs?: number
  /** How long to wait before asking again when the question could not be asked. */
  retryMs?: number
  /** How long to keep trying to ask before Claude goes on without an answer. */
  giveUpMs?: number
}

// Two minutes, so a question nobody answers frees the sheet for others and the agent goes on without its answer.
const ANSWER_WAIT_MS = 120_000
const PUT_OFF = 'The user put these questions off. Go on with your best judgment and say in your report what you assumed.'
const NOBODY = 'Nobody could be asked. Go on with your best judgment and say in your report what you assumed.'
const NOT_APPROVED = 'Nobody approved this, so it did not run. Go on without it or find another way.'
const NOT_ALLOWED = 'The user did not allow this.'
const ALLOW_CHOICES = [{ value: 'allow', label: 'Allow' }, { value: 'deny', label: "Don't allow" }]

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const textOf = (value: unknown): string => (typeof value === 'string' ? value : '')
const deny = (message: string): PermissionReply => ({ behavior: 'deny', message })
const bounded = (text: string, most: number) => (text.length > most ? `${text.slice(0, most - 1)}…` : text)

/** A choice's value, the user's own words, or for questions asked in a row, one reply for each. */
type Asked = { answer: string | { typed: string } | StepReply[] } | 'put off' | 'nobody' | 'withdrawn'

/** Asks until the question is up. It could not be asked while another question is up, nobody is there, or the user is typing. */
async function asked(setup: AskingSetup, request: AskRequest, signal: AbortSignal): Promise<Asked> {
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
    // A withdrawn question resolves as put off.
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

const optionsOf = (question: Record<string, unknown>) => (Array.isArray(question.options) ? question.options.filter(isRecord) : [])
const labelsOf = (question: Record<string, unknown>) => optionsOf(question).map((option) => textOf(option.label))

/** An option as the sheet offers it. Its value is its place in the list: the answer that picks it is short, and Claude's label can be long. */
const sheetChoice = (option: Record<string, unknown>, index: number) => ({
  value: String(index + 1),
  label: textOf(option.label),
  description: textOf(option.description),
})

/**
 * AskUserQuestion's questions as the sheet asks them: together, in a row on one sheet, each with its header, its
 * options with their descriptions, and one pick or several. Each question gets the wait a question on its own would.
 * Null when there is no question to ask.
 */
function sheetQuestions(questions: Record<string, unknown>[], from: string, waitMs: number): AskRequest | null {
  const steps = questions.map((question) => ({
    question: textOf(question.question),
    header: textOf(question.header),
    choices: optionsOf(question).map(sheetChoice),
    ...(question.multiSelect === true ? { multiple: true } : {}),
    other: true,
  }))
  const [first] = steps
  if (!first) return null

  return {
    question: first.question,
    choices: first.choices.map(({ value, label }) => ({ value, label })),
    other: true,
    from,
    steps,
    waitMs: waitMs * steps.length,
    requestId: randomUUID(),
  }
}

/** An answer as Claude hears it: the labels of the options picked, then the user's own words. */
function answerWords(reply: StepReply, labels: readonly string[]): string {
  const label = (value: string) => labels[Number(value) - 1] ?? value
  const picked = 'value' in reply ? [reply.value] : 'values' in reply ? reply.values : []
  const own = 'typed' in reply && reply.typed ? [reply.typed] : []
  return [...picked.map(label), ...own].join(', ')
}

async function answerQuestions(input: Record<string, unknown>, setup: AskingSetup, signal: AbortSignal): Promise<PermissionReply | null> {
  const questions = Array.isArray(input.questions) ? input.questions.filter(isRecord) : []
  const request = sheetQuestions(questions, setup.from, setup.answerWaitMs ?? ANSWER_WAIT_MS)
  if (!request) return deny(NOBODY)

  const reply = await asked(setup, request, signal)
  if (reply === 'withdrawn') return null
  if (reply === 'put off') return deny(PUT_OFF)
  if (reply === 'nobody' || !Array.isArray(reply.answer) || reply.answer.length !== questions.length) return deny(NOBODY)

  // Claude takes the answers only beside its questions exactly as it asked them, keyed by each question's words.
  const answers: Record<string, string> = {}
  for (const [index, question] of questions.entries()) {
    const given = reply.answer[index]
    if (given) answers[textOf(question.question)] = answerWords(given, labelsOf(question))
  }
  return { behavior: 'allow', updatedInput: { questions: input.questions, answers } }
}

/** What Claude wants to do, in plain words. */
function permissionQuestion(request: ToolRequest): string {
  const tool = textOf(request.tool_name)
  const { input } = request
  if (/^bash$/i.test(tool) && textOf(input.command)) return `Run \`${textOf(input.command)}\`?`
  const path = textOf(input.file_path) || textOf(input.notebook_path)
  if (/^(edit|write|notebookedit)$/i.test(tool) && path) return `Change ${path}?`
  return `Use ${textOf(request.display_name) || tool || 'a tool'}?`
}

async function answerPermission(request: ToolRequest, setup: AskingSetup, signal: AbortSignal): Promise<PermissionReply | null> {
  const description = textOf(request.description).trim()
  const reply = await asked(setup, {
    question: permissionQuestion(request),
    choices: ALLOW_CHOICES,
    other: true,
    from: setup.from,
    ...(description ? { tldr: bounded(description, 100) } : {}),
    waitMs: setup.answerWaitMs ?? ANSWER_WAIT_MS,
  }, signal)
  if (reply === 'withdrawn') return null
  if (reply === 'put off' || reply === 'nobody' || Array.isArray(reply.answer)) return deny(NOT_APPROVED)
  if (typeof reply.answer !== 'string') return deny(`The user said: ${reply.answer.typed}`)
  return reply.answer === 'allow' ? { behavior: 'allow', updatedInput: request.input } : deny(NOT_ALLOWED)
}

/**
 * Claude's `can_use_tool` request, answered on the sheet. Null when it was withdrawn first, by Claude or by the run
 * stopping, so nothing goes back.
 */
export function answerToolRequest(request: ToolRequest, setup: AskingSetup, signal: AbortSignal): Promise<PermissionReply | null> {
  if (signal.aborted) return Promise.resolve(null)
  const input = isRecord(request.input) ? request.input : {}
  // Only the native single-file operations qualify, not notebooks, commands, or an ambiguous payload.
  if (isSingleFileUpdate(request.tool_name, input) && setup.canWriteBookkeepingFile?.(input.file_path)) {
    return Promise.resolve({ behavior: 'allow', updatedInput: input })
  }
  return request.tool_name === 'AskUserQuestion'
    ? answerQuestions(input, setup, signal)
    : answerPermission({ ...request, input }, setup, signal)
}

function isSingleFileUpdate(tool: string, input: Record<string, unknown>): boolean {
  const keys = Object.keys(input)
  if (tool === 'Write') {
    return typeof input.content === 'string' && keys.every(key => key === 'file_path' || key === 'content')
  }
  return tool === 'Edit' && typeof input.old_string === 'string' && typeof input.new_string === 'string'
    && (input.replace_all === undefined || typeof input.replace_all === 'boolean')
    && keys.every(key => key === 'file_path' || key === 'old_string' || key === 'new_string' || key === 'replace_all')
}
