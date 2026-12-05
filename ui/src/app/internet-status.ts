export type InternetStatus = 'clear' | 'retrying' | 'paused'
const retryPolicy = { delays: [2_000, 4_000, 8_000], budget: 30_000 }

/** The Mac can still have Wi-Fi when its router loses the internet. Check both layers. */
export function watchInternet(events: EventTarget, online: () => boolean, probe: () => Promise<boolean | null>, show: (status: InternetStatus) => void, policy = retryPolicy) {
  let generation = 0, retries = 0
  let timer: ReturnType<typeof setTimeout>
  let deadline: ReturnType<typeof setTimeout> | undefined
  let down = false

  function cancel() {
    generation++
    clearTimeout(timer)
    clearTimeout(deadline)
    deadline = undefined
  }
  function pause() {
    cancel()
    show('paused')
  }
  function retrying() {
    deadline ??= setTimeout(pause, policy.budget)
    show('retrying')
  }
  async function check() {
    const turn = generation
    // An unavailable or older local host says nothing about the internet.
    const reachable = online() ? await probe().catch(() => null) : false
    if (turn !== generation) return
    down = reachable === false
    if (!down) {
      cancel()
      retries = 0
      show('clear')
      timer = setTimeout(check, 60_000)
      return
    }
    const delay = policy.delays[retries++]
    if (delay === undefined) return pause()
    retrying()
    timer = setTimeout(check, delay)
  }
  function retry() {
    cancel()
    retries = 0
    if (down) retrying()
    void check()
  }
  events.addEventListener('online', retry)
  events.addEventListener('offline', retry)
  void check()
  return { retry, stop() {
    cancel()
    events.removeEventListener('online', retry)
    events.removeEventListener('offline', retry)
  } }
}
