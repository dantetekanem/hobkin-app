export type RoutineAlert = {
  kind?: 'routine'
  routineId: string
  runId: string
  blockId: string
  driftId: string
  title: string
  body: string
  at: number
}

export type RoutineAlertAction = 'still-on-task' | 'snooze' | 'end'
export type RoutineAlertEffects = {
  homeId: string
  storage: Pick<Storage, 'getItem' | 'setItem'>
  preferences: (routineId: string) => { approvedAt: number | null; chime: boolean }
  enabled: (routineId: string) => boolean
  active: (alert: RoutineAlert) => boolean
  focused: () => boolean
  now?: () => number
  banner: (alert: RoutineAlert | null) => void
  notify: (alert: RoutineAlert, openBanner: (chime?: boolean) => void) => void | Promise<void>
  chime: () => void
}

const THIRTY_MINUTES = 30 * 60_000
export const ROUTINE_ALERT_EXPIRY_MS = THIRTY_MINUTES

type Receipt = { key: string; state: 'delivered' | 'suppressed' | 'acknowledged' }
type Block = { key: string; snoozedUntil: number; ended: boolean }
type Ledger = { receipts: Receipt[]; blocks: Block[] }
const driftKey = (alert: RoutineAlert) => JSON.stringify([alert.routineId, alert.blockId, alert.driftId])
export const sameSignal = (a: RoutineAlert, b: RoutineAlert) => driftKey(a) === driftKey(b) && a.runId === b.runId && a.at === b.at && a.kind === b.kind
const blockKey = (alert: RoutineAlert) => JSON.stringify([alert.routineId, alert.blockId])

export class RoutineAlertController {
  private pending: { alert: RoutineAlert; approvedAt: number; ready: boolean; chime: boolean }[] = []
  private current: (typeof this.pending)[number] | null = null
  private disposed = false
  private readonly key: string
  private readonly effects: RoutineAlertEffects

  constructor(effects: RoutineAlertEffects) {
    this.effects = effects
    this.key = `hobkin:routine-alert-receipts:${JSON.stringify(effects.homeId)}`
  }

  private now() { return this.effects.now?.() ?? Date.now() }

  private approval(alert: RoutineAlert): number | null {
    try {
      const approvedAt = this.effects.preferences(alert.routineId).approvedAt
      const now = this.now()
      return this.effects.active(alert) && this.effects.enabled(alert.routineId) && approvedAt !== null && Number.isFinite(approvedAt) &&
        Number.isFinite(alert.at) && alert.at >= approvedAt && alert.at <= now && now - alert.at < ROUTINE_ALERT_EXPIRY_MS &&
        alert.routineId && alert.blockId && alert.driftId ? approvedAt : null
    } catch { return null }
  }

  private ledger(): Ledger {
    const raw = this.effects.storage.getItem(this.key)
    if (raw === null) return { receipts: [], blocks: [] }
    const ledger = JSON.parse(raw) as Ledger
    if (!Array.isArray(ledger.receipts) || !Array.isArray(ledger.blocks) ||
        !ledger.receipts.every((r) => typeof r.key === 'string' && ['delivered', 'suppressed', 'acknowledged'].includes(r.state)) ||
        !ledger.blocks.every((b) => typeof b.key === 'string' && Number.isFinite(b.snoozedUntil) && typeof b.ended === 'boolean')) {
      throw Error('Invalid routine alert receipts')
    }
    return ledger
  }

  private save(ledger: Ledger) { this.effects.storage.setItem(this.key, JSON.stringify(ledger)) }

  private next() {
    const next = this.pending.find(item => item.ready) ?? null
    if (next === this.current) return
    this.current = next
    this.effects.banner(next?.alert ?? null)
    if (next?.chime) {
      next.chime = false
      if (this.effects.preferences(next.alert.routineId).chime) this.effects.chime()
    }
  }

  reconcile() {
    this.pending = this.pending.filter(item => this.approval(item.alert) === item.approvedAt)
    this.next()
  }

  canDeliver(alert: RoutineAlert): boolean {
    if (this.disposed || this.approval(alert) === null) return false
    try { return !this.ledger().receipts.some(receipt => receipt.key === driftKey(alert)) } catch { return false }
  }

  canAct(alert: RoutineAlert, native = false): boolean {
    const item = native ? this.pending.find(candidate => sameSignal(candidate.alert, alert) && !candidate.ready) : this.current
    return !this.disposed && item != null && sameSignal(item.alert, alert) && this.approval(alert) === item.approvedAt
  }

  /** Read the actual local offer, without delivering, reconciling, or changing receipts. */
  offered(alert: RoutineAlert): 'banner' | 'pending' | null {
    if (this.canAct(alert)) return 'banner'
    if (this.canAct(alert, true)) return 'pending'
    return null
  }

  /** Navigation only: bring an already pending occurrence onto its native banner without a chime. */
  reveal(alert: RoutineAlert): boolean {
    if (this.canAct(alert)) return true
    if (this.current || !this.canAct(alert, true)) return false
    const item = this.pending.find(candidate => sameSignal(candidate.alert, alert))!
    item.ready = true
    item.chime = false
    this.next()
    return this.canAct(alert)
  }

  deliver(alert: RoutineAlert): boolean {
    if (this.disposed) return false
    this.reconcile()
    const approvedAt = this.approval(alert)
    if (approvedAt === null) return false
    try {
      const ledger = this.ledger()
      if (ledger.receipts.some((r) => r.key === driftKey(alert))) return false
      const block = ledger.blocks.find((b) => b.key === blockKey(alert))
      const suppressed = Boolean(block && (block.ended || block.snoozedUntil > this.now()))
      ledger.receipts.push({ key: driftKey(alert), state: suppressed ? 'suppressed' : 'delivered' })
      this.save(ledger)
      if (suppressed) return false
    } catch { return false }
    this.pending = this.pending.filter(item => item.alert.routineId !== alert.routineId)
    const focused = this.effects.focused()
    const current = { alert: { ...alert }, approvedAt, ready: focused, chime: focused }
    this.pending.push(current)
    this.next()
    if (!focused) {
      const open = (chime = false) => {
        this.reconcile()
        if (!this.pending.includes(current) || current.ready) return
        current.ready = true
        current.chime = chime
        this.next()
      }
      try { void Promise.resolve(this.effects.notify(current.alert, open)).catch(() => {}) } catch { /* A failed native delivery must not trigger another surface. */ }
    }
    return true
  }

  act(action: RoutineAlertAction, alert: RoutineAlert, native = false): boolean {
    this.reconcile()
    if (!this.canAct(alert, native)) return false
    try {
      const ledger = this.ledger()
      const receipt = ledger.receipts.find((r) => r.key === driftKey(alert))
      if (receipt?.state !== 'delivered') return false
      if (action === 'snooze' || action === 'end') {
        let block = ledger.blocks.find((b) => b.key === blockKey(alert))
        if (!block) {
          block = { key: blockKey(alert), snoozedUntil: 0, ended: false }
          ledger.blocks.push(block)
        }
        if (action === 'snooze') block.snoozedUntil = this.now() + THIRTY_MINUTES
        else block.ended = true
      }
      receipt.state = 'acknowledged'
      this.save(ledger)
    } catch { return false }
    this.pending = this.pending.filter(item => !sameSignal(item.alert, alert))
    this.next()
    return true
  }

  dispose() {
    this.disposed = true
    this.pending = []
    this.next()
  }
}
