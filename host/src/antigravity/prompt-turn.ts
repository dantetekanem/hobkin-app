type Reply = Record<string, unknown>

interface Prompt {
  reply: Promise<Reply>
  compact: boolean
}

/** In agy ACP the successful steer takes over the open turn. Its predecessor replies at handoff;
 * the new request stays open until the next handoff or actual completion. */
export class AcpPromptTurn {
  private owner: Prompt
  private admissions = Promise.resolve()
  private closed = false
  private readonly onPartial: (reply: Reply) => void

  constructor(first: Prompt, onPartial: (reply: Reply) => void) {
    this.owner = first
    this.onPartial = onPartial
  }

  steer(submit: () => Prompt): Promise<void> {
    const admitted = this.admissions.then(async () => {
      if (this.closed) throw Object.assign(Error('That check has finished.'), { notQueued: true })
      const previous = this.owner
      const next = submit()
      // Reject a refused steer immediately, without replacing or waiting out the running prompt.
      const released = await Promise.race([previous.reply, next.reply.then(() => previous.reply)])
      this.onPartial(released)
      this.owner = next
    })
    // Serialize only the handoffs, not the execution of the admitted prompt.
    this.admissions = admitted.catch(() => {})
    return admitted
  }

  async finish(): Promise<{ response: Reply; compact: boolean }> {
    try {
      for (;;) {
        const owner = this.owner
        const response = await owner.reply
        let barrier: Promise<void>
        do {
          barrier = this.admissions
          await barrier
        } while (barrier !== this.admissions)
        if (owner === this.owner) return { response, compact: owner.compact }
      }
    } finally {
      this.closed = true
    }
  }
}
