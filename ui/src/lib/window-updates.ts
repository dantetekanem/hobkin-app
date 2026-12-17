type Kind = 'reload' | 'restart'

/** Speech, retryable audio and unsaved drafts are owned by this window, not by a mounted screen. */
export class WindowUpdates {
  private holds = 0
  private drafts = false
  private applying = false
  private scheduled = false
  private pending: { kind: Kind; apply: () => unknown } | undefined

  hold(): () => void {
    if (this.applying) throw Error('Hobkin is applying an update. Try again when the window is ready.')
    this.holds++
    let held = true
    return () => {
      if (!held) return
      held = false
      this.holds--
      this.flush()
    }
  }

  setDrafts(value: boolean) {
    this.drafts = value
    this.flush()
  }

  request(kind: Kind, apply: () => unknown) {
    if (this.applying || (kind === 'reload' && this.pending?.kind === 'restart')) return
    this.pending = { kind, apply }
    this.flush()
  }

  private flush() {
    if (this.scheduled || this.holds || this.drafts || this.applying || !this.pending) return
    // Store updates can synchronously move words between a draft and a delivery receipt. Wait for both writes.
    this.scheduled = true
    queueMicrotask(() => {
      this.scheduled = false
      if (this.holds || this.drafts || this.applying || !this.pending) return
      const { apply } = this.pending
      this.pending = undefined
      this.applying = true
      try { void Promise.resolve(apply()).catch(() => { this.applying = false }) }
      catch { this.applying = false }
    })
  }
}

const kept = globalThis as { __hobkinWindowUpdates?: WindowUpdates }
export const windowUpdates = (kept.__hobkinWindowUpdates ??= new WindowUpdates())
export const reloadWhenSafe = () => windowUpdates.request('reload', () => location.reload())
