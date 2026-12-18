import type { ChatMessage } from './snapshot.ts'

/**
 * How the conversation changes on the wire. hobkin keeps the last 100 messages and rebuilds the list on every refresh,
 * so the host sends only what differs: a reply appended, a notice slotted in by its time, the oldest message dropped.
 */
export type MessageOp =
  /** Replace the whole list. */
  | { op: 'reset'; messages: ChatMessage[] }
  /** Add to the end. */
  | { op: 'append'; messages: ChatMessage[] }
  /** Put in front of the message with this id. */
  | { op: 'insert'; before: string; message: ChatMessage }
  /** Replace the message with this id, in place. */
  | { op: 'update'; id: string; message: ChatMessage }
  | { op: 'remove'; ids: string[] }

/** The steps from one list to the next. Applying them to `previous` gives `next` exactly. */
export function diffMessages(previous: readonly ChatMessage[], next: readonly ChatMessage[]): MessageOp[] {
  const reset = (): MessageOp[] => [{ op: 'reset', messages: [...next] }]
  if (!previous.length) return next.length ? reset() : []

  const before = new Map<string, ChatMessage>()
  for (let i = 0; i < previous.length; i++) {
    const message = previous[i]!
    if (before.has(message.id)) return reset()
    before.set(message.id, message)
  }
  const after = new Map<string, ChatMessage>()
  for (let i = 0; i < next.length; i++) {
    const message = next[i]!
    if (after.has(message.id)) return reset()
    after.set(message.id, message)
  }

  // Messages on both sides must keep their order, or the lists differ by more than these steps can say.
  const kept: ChatMessage[] = []
  const removed: string[] = []
  for (let i = 0; i < previous.length; i++) {
    const message = previous[i]!
    if (after.has(message.id)) kept.push(message)
    else removed.push(message.id)
  }
  if (!kept.length) return reset()

  const keptInNext: ChatMessage[] = []
  let lastKept = -1
  for (let i = 0; i < next.length; i++) {
    const message = next[i]!
    if (before.has(message.id)) {
      if (kept[keptInNext.length]?.id !== message.id) return reset()
      keptInNext.push(message)
      lastKept = i
    }
  }
  if (keptInNext.length !== kept.length) return reset()

  const ops: MessageOp[] = []
  if (removed.length) ops.push({ op: 'remove', ids: removed })

  const inserts: MessageOp[] = []
  let anchorId = next[lastKept]!.id
  for (let index = lastKept - 1; index >= 0; index--) {
    const message = next[index]!
    if (before.has(message.id)) {
      anchorId = message.id
    } else {
      // The anchor is the first kept message after `index`, so it is in the list whatever was inserted so far.
      inserts.push({ op: 'insert', before: anchorId, message })
    }
  }
  for (let i = inserts.length - 1; i >= 0; i--) ops.push(inserts[i]!)

  if (lastKept + 1 < next.length) ops.push({ op: 'append', messages: next.slice(lastKept + 1) })

  // The same object is the same message, so only one that was replaced is compared.
  for (const message of keptInNext) {
    const old = before.get(message.id)
    if (old !== message && JSON.stringify(old) !== JSON.stringify(message)) ops.push({ op: 'update', id: message.id, message })
  }
  return ops
}

export function applyMessageOps(messages: readonly ChatMessage[], ops: readonly MessageOp[]): ChatMessage[] {
  let list = [...messages]
  for (const step of ops) {
    if (step.op === 'reset') list = [...step.messages]
    else if (step.op === 'append') list.push(...step.messages)
    else if (step.op === 'remove') {
      const gone = new Set(step.ids)
      list = list.filter((message) => !gone.has(message.id))
    } else if (step.op === 'update') {
      for (let i = 0; i < list.length; i++) {
        if (list[i]!.id === step.id) list[i] = step.message
      }
    } else {
      const at = list.findIndex((message) => message.id === step.before)
      list.splice(at === -1 ? list.length : at, 0, step.message)
    }
  }
  return list
}
