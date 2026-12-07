export type InternetStatus = 'clear' | 'retrying' | 'paused'
const retryPolicy = { delays: [2_000, 4_000, 8_000], budget: 30_000 }

/** Sleep and browser network changes say nothing about a request. Stay idle until an agent actually fails. */
export function watchInternet(subscribeFailures: (listener: () => void) => () => void, probe: () => Promise<boolean | null>, show: (status: InternetStatus) => void, policy = retryPolicy) {
  let phase: 'idle' | 'checking' | 'paused' | 'stopped' = 'idle'
  let generation = 0, retries = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  let deadline: ReturnType<typeof setTimeout> | undefined

  function cancel() {
    generation++
    clearTimeout(timer)
    clearTimeout(deadline)
    deadline = undefined
  }
  function pause() {
    cancel()
    phase = 'paused'
    show('paused')
  }
  function retrying() {
    deadline ??= setTimeout(pause, policy.budget)
    show('retrying')
  }
  async function check() {
    const turn = generation
    // An unavailable or older local host says nothing about the internet.
    const reachable = await probe().catch(() => null)
    if (turn !== generation) return
    if (reachable !== false) {
      cancel()
      phase = 'idle'
      show('clear')
      return
    }
    const delay = policy.delays[retries++]
    if (delay === undefined) return pause()
    retrying()
    timer = setTimeout(check, delay)
  }
  function retry() {
    if (phase === 'checking' || phase === 'stopped') return
    if (phase === 'paused') retrying()
    phase = 'checking'
    retries = 0
    void check()
  }
  const unsubscribe = subscribeFailures(retry)
  return { retry, stop() {
    phase = 'stopped'
    cancel()
    unsubscribe()
  } }
}
