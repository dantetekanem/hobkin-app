import type { MemoryNowDriveAction, MemoryNowDriveReceipt } from 'hobkin/src/cli/memory-now-drive-contract.mjs'
import type { MemoryNowChange, MemoryNowChanged } from '#shared/protocol/memory.ts'

export interface NowObservation { owner: object; seat: object; home: string; epoch: number; version: string; rows: readonly string[] }
export interface NowPending { action: Exclude<MemoryNowDriveAction, { op: 'show' }>; change: MemoryNowChange; observation: NowObservation; until: number }
const same = (a: NowObservation, b: NowObservation) => a.owner === b.owner && a.seat === b.seat && a.home === b.home && a.epoch === b.epoch && a.version === b.version && a.rows.length === b.rows.length && a.rows.every((word, index) => word === b.rows[index])

/** A private request can only offer a native handoff. The user's explicit confirmation is the sole write edge. */
export function createNowHandoff(observe: () => NowObservation | undefined, send: (change: MemoryNowChange) => Promise<MemoryNowChanged>, present: (pending?: NowPending) => void, now = Date.now) {
  let pending: NowPending | undefined
  let last: { observation: NowObservation; receipt: string } | undefined
  let sending = false
  function clear() { pending = undefined; present() }
  function stage(action: MemoryNowDriveAction, mayAct: () => boolean): MemoryNowDriveReceipt | undefined {
    const observed = observe()
    if (!observed || !mayAct() || sending) return
    if (last && !same(last.observation, observed)) last = undefined
    if (action.op === 'show') return { op: 'show', status: 'shown', version: observed.version, rows: observed.rows.map((text, index) => ({ row: index + 1, text })), ...(last && { receipt: last.receipt }) }
    if (pending) return
    let change: MemoryNowChange
    if (action.op === 'undo') {
      if (last?.receipt !== action.receipt) return
      change = { action: 'undo', version: observed.version, receipt: action.receipt }
    } else {
      if (action.version !== observed.version) return
      if (action.op === 'add') {
        if (observed.rows.length >= 20) return
        change = { action: 'add', text: action.text, version: observed.version }
      } else {
        const item = observed.rows[action.row - 1]
        if (item === undefined) return
        change = { action: action.op === 'edit' ? 'replace' : 'remove', version: observed.version, row: action.row, item, ...('text' in action && { text: action.text }) }
      }
    }
    if (!mayAct()) return
    pending = { action, change, observation: observed, until: now() + 30_000 }
    present(pending)
    return { op: action.op, status: 'awaiting-user' }
  }
  async function confirm(proposed: NowPending, trusted: boolean): Promise<boolean> {
    const observed = observe()
    if (!trusted || sending || pending !== proposed) return false
    clear()
    if (!observed || now() >= proposed.until || !same(observed, proposed.observation)) return false
    sending = true
    last = undefined
    try {
      const answer = await send(proposed.change)
      if (!answer.ok || !answer.now || !answer.nowVersion) return false
      const expected = { ...observed, rows: [...answer.now], version: answer.nowVersion }
      const current = observe()
      if (!current || !same(expected, current)) return false
      if (answer.receipt) last = { observation: expected, receipt: answer.receipt }
      return true
    } finally { sending = false }
  }
  return { stage, confirm, clear, reset: () => { clear(); last = undefined } }
}
