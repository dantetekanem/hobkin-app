import { CHAT_EFFORTS, type ChatEffort } from '#shared/protocol/hobkins.ts'
import { EFFORTS } from '#shared/tiers/tiers.ts'

/** What the message box asks of an agent that works: a model, a thinking level, or what to write instead. */
export type ChangeLine = { model: string } | { effort: ChatEffort } | { problem: string }

const MODEL_HELP = 'Write /model and a model, such as /model opus.'

/**
 * Whether a line in an agent's message box changes how it works instead of being a message: `/model` with one model,
 * or `/effort` with one of Pi's thinking levels. Anything else, including a line that only mentions them, is a
 * message (null). Spec: 048-work-mac-fixes entry 33.
 */
export function changeLine(text: string, localPiChat = false): ChangeLine | null {
  const match = /^\/(model|effort)(?:[ \t]+(.*))?$/.exec(text.trim())
  if (!match) return null
  const words = (match[2] ?? '').trim().split(/\s+/).filter(Boolean)
  if (match[1] === 'model') return words.length === 1 ? { model: words[0]! } : { problem: MODEL_HELP }
  const efforts = localPiChat ? CHAT_EFFORTS : EFFORTS
  const level = efforts.find((effort) => effort === words[0])
  return words.length === 1 && level ? { effort: level } : { problem: `Write /effort and one of ${efforts.join(', ')}.` }
}
