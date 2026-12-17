/** Only the native parent's pipe changes capture IDs; an ordinary window socket reconnect cannot release them. */
export class HostSpeechHold {
  private readonly captures = new Set<string>()
  private retiring = false

  acquire(id: string) {
    if (this.retiring || (this.captures.size >= 2 && !this.captures.has(id))) return false
    this.captures.add(id)
    return true
  }

  release(id: string) { this.captures.delete(id) }

  /** Called synchronously at the restart decision, before signalling the process. */
  retire() {
    if (this.retiring || this.captures.size) return false
    this.retiring = true
    return true
  }
}
