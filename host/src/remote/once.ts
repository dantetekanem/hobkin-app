const KEPT = 512

/**
 * Lets a request of the phone happen once. When the connection dropped before the answer arrived, the phone sends the
 * same request again with the same id, and gets the answer of the first time.
 */
export class Once {
  readonly #devices = new Map<string, Map<string, Promise<unknown>>>()

  run<Answer>(device: string, id: string, act: () => Promise<Answer>): Promise<Answer> {
    let answers = this.#devices.get(device)
    if (!answers) this.#devices.set(device, (answers = new Map()))
    const key = id.toLowerCase()
    const before = answers.get(key) as Promise<Answer> | undefined
    if (before) return before
    const answer = act()
    answers.set(key, answer)
    if (answers.size > KEPT) answers.delete(answers.keys().next().value!)
    // Whoever asked hears of a failure. Kept here, it must not count as one nobody handled.
    answer.catch(() => {})
    return answer
  }
}
