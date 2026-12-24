import type { SavedJobSession } from '#shared/commands/registry.ts'
import { nameCommand } from '../agent-activity/command-label.ts'
import { entryTime } from './saved-run.ts'
import { timeOf } from './time.ts'

/**
 * Pure projection of a saved Pi job session into the clean top-to-bottom "How it ran" log:
 * timestamp, short action verb, one-line command/target, optional error flag, and run summary stats.
 */

export interface HowItRanStep {
  key: string
  /** 1-based entry index in `session.entries` for `data-saved-step`. */
  entryIndex: number
  timestamp: number | null
  verb: string
  /** Single-line summary shown in the log row. */
  text: string
  /** Monospace for commands, file paths, and queries; proportional for the initial prompt ("Asked"). */
  mono: boolean
  failed: boolean
  /** Full text shown when the user expands the step. */
  detail: string | null
  /** Tool result text when paired with a tool call. */
  output: string | null
}

export interface HowItRanSummary {
  model: string | null
  durationSec: number | null
  usd: number | null
  steps: HowItRanStep[]
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)

const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim()

function extractText(content: unknown): string {
  if (typeof content === 'string') return content.trim()
  if (!Array.isArray(content)) return ''
  const parts: string[] = []
  for (const item of content) {
    if (isRecord(item) && item.type === 'text' && typeof item.text === 'string' && item.text.trim()) {
      parts.push(item.text.trim())
    }
  }
  return parts.join('\n').trim()
}

function firstStringArg(args: Record<string, unknown>, keys: readonly string[]): string | null {
  for (const key of keys) {
    const value = args[key]
    if (typeof value === 'string' && value.trim()) return value.trim()
  }
  for (const value of Object.values(args)) {
    if (typeof value === 'string' && value.trim()) return value.trim()
  }
  return null
}

function describeToolCall(name: string, rawArgs: unknown): { verb: string; text: string; detail: string | null } {
  const args = isRecord(rawArgs) ? rawArgs : {}
  const lower = name.toLowerCase()

  if (lower === 'bash' || lower === 'shell' || lower === 'exec') {
    const command = firstStringArg(args, ['command', 'cmd']) ?? ''
    const named = command ? nameCommand(command) : null
    const verb = named?.done ?? 'Run'
    const rest = named?.rest ?? command
    return { verb, text: oneLine(rest) || name, detail: command || null }
  }
  if (lower === 'read' || lower === 'read_file') {
    const path = firstStringArg(args, ['path', 'file_path', 'file']) ?? ''
    return { verb: 'Read', text: oneLine(path) || name, detail: path || null }
  }
  if (lower === 'edit' || lower === 'edit_file') {
    const path = firstStringArg(args, ['path', 'file_path', 'file']) ?? ''
    return { verb: 'Edit', text: oneLine(path) || name, detail: path || null }
  }
  if (lower === 'write' || lower === 'write_file') {
    const path = firstStringArg(args, ['path', 'file_path', 'file']) ?? ''
    return { verb: 'Write', text: oneLine(path) || name, detail: path || null }
  }
  if (lower === 'grep' || lower === 'rg' || lower === 'find' || lower === 'glob' || lower === 'agentic_search') {
    const query = firstStringArg(args, ['query', 'pattern', 'path']) ?? ''
    return { verb: 'Search', text: oneLine(query) || name, detail: query || null }
  }
  if (lower === 'web_search' || lower === 'web_read' || lower === 'fetch_content' || lower === 'source_check') {
    const target = firstStringArg(args, ['query', 'url', 'claim']) ?? ''
    return { verb: 'Web', text: oneLine(target) || name, detail: target || null }
  }
  if (lower === 'codemode') {
    const code = firstStringArg(args, ['code']) ?? ''
    const first = code.split('\n').map((line) => line.trim()).find((line) => line && !line.startsWith('//')) ?? ''
    return { verb: 'Script', text: oneLine(first) || 'codemode', detail: code || null }
  }

  const label = name.replace(/[_-]+/g, ' ').trim()
  const verb = label ? `${label[0]!.toUpperCase()}${label.slice(1)}` : 'Tool'
  const summary = firstStringArg(args, ['path', 'query', 'command', 'url', 'id', 'name', 'title']) ?? JSON.stringify(args)
  return { verb: verb.length > 10 ? verb.split(' ')[0]! : verb, text: oneLine(summary) || name, detail: JSON.stringify(args, null, 2) }
}

function cleanModelName(raw: string): string {
  const trimmed = raw.trim()
  const slash = trimmed.lastIndexOf('/')
  return slash >= 0 ? trimmed.slice(slash + 1) : trimmed
}

export function formatRunDuration(seconds: number): string {
  const whole = Math.max(0, Math.round(seconds))
  if (whole < 60) return `${whole} s`
  const mins = Math.floor(whole / 60)
  const secs = whole % 60
  if (mins < 60) return secs ? `${mins} min ${secs} s` : `${mins} min`
  const hours = Math.floor(mins / 60)
  const remMins = mins % 60
  return remMins ? `${hours} h ${remMins} min` : `${hours} h`
}

export function formatRunCost(usd: number): string {
  return usd < 0.01 ? `$${usd.toFixed(3)}` : `$${usd.toFixed(2)}`
}

export function parseHowItRan(session: SavedJobSession): HowItRanSummary {
  const results = new Map<string, { failed: boolean; output: string }>()
  let firstAt: number | null = null
  let lastAt: number | null = null
  let model: string | null = null
  let totalCost = 0
  let hasCost = false

  for (const entry of session.entries) {
    const at = timeOf(entryTime(entry))
    if (at !== null) {
      if (firstAt === null || at < firstAt) firstAt = at
      if (lastAt === null || at > lastAt) lastAt = at
    }
    if (entry.type === 'model_change' && typeof entry.modelId === 'string' && entry.modelId.trim()) {
      model = cleanModelName(entry.modelId)
    }
    const message = isRecord(entry.message) ? entry.message : null
    if (!message) continue
    if (typeof message.model === 'string' && message.model.trim()) {
      model = cleanModelName(message.model)
    }
    const usage = isRecord(message.usage) ? message.usage : null
    const cost = usage && isRecord(usage.cost) ? usage.cost.total : undefined
    if (typeof cost === 'number' && Number.isFinite(cost) && cost > 0) {
      totalCost += cost
      hasCost = true
    }
    if (message.role === 'toolResult' && typeof message.toolCallId === 'string') {
      results.set(message.toolCallId, {
        failed: message.isError === true,
        output: extractText(message.content),
      })
    }
  }

  const steps: HowItRanStep[] = []
  let sawAsked = false

  session.entries.forEach((entry, index) => {
    const entryIndex = index + 1
    const message = isRecord(entry.message) ? entry.message : null
    if (!message) return
    const at = timeOf(entryTime(entry))
    const role = message.role

    if (role === 'user' && !sawAsked) {
      const prompt = extractText(message.content)
      if (prompt) {
        sawAsked = true
        steps.push({
          key: `${String(entry.id ?? entryIndex)}:asked`,
          entryIndex,
          timestamp: at,
          verb: 'Asked',
          text: oneLine(prompt),
          mono: false,
          failed: false,
          detail: prompt,
          output: null,
        })
      }
      return
    }

    if (role === 'assistant') {
      const toolCalls = Array.isArray(message.content)
        ? message.content.filter((item): item is Record<string, unknown> => isRecord(item) && item.type === 'toolCall' && typeof item.name === 'string')
        : []
      if (toolCalls.length > 0) {
        toolCalls.forEach((item, partIndex) => {
          const id = typeof item.id === 'string' ? item.id : ''
          const outcome = id ? results.get(id) : undefined
          const { verb, text, detail } = describeToolCall(item.name as string, item.arguments)
          steps.push({
            key: `${String(entry.id ?? entryIndex)}:${id || partIndex}`,
            entryIndex,
            timestamp: at,
            verb,
            text,
            mono: true,
            failed: outcome?.failed ?? false,
            detail,
            output: outcome?.output || null,
          })
        })
      } else {
        const reply = extractText(message.content)
        if (reply) {
          steps.push({
            key: `${String(entry.id ?? entryIndex)}:wrote`,
            entryIndex,
            timestamp: at,
            verb: 'Wrote',
            text: oneLine(reply),
            mono: false,
            failed: false,
            detail: reply,
            output: null,
          })
        }
      }
    }
  })

  const durationSec = firstAt !== null && lastAt !== null && lastAt >= firstAt ? Math.round((lastAt - firstAt) / 1000) : null
  return {
    model,
    durationSec,
    usd: hasCost ? Math.round(totalCost * 10000) / 10000 : null,
    steps,
  }
}
