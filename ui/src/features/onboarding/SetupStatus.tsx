import { useEffect, useState } from 'react'
import { hostStore, useHost } from '@/lib/host/index.ts'

/** One clock per signed-in startup. Never delays setup, retries authentication or decides whether chat failed. */
function StartingChat() {
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), 10_000)
    return () => clearTimeout(timer)
  }, [])
  return slow ? <p className={notice}>Chat is still starting…</p> : null
}

const notice = 'rounded-2xl border border-border bg-card px-4 py-2 text-[13px] text-card-foreground shadow-panel'

/** Remains mounted after the user leaves setup or Settings. An existing local install is not a new completion. */
export function SetupStatus() {
  const opening = useHost(s => s.link === 'open' && s.model === 'live' && s.signIn.status === 'signed-in' && s.owner?.state === 'opening'
    ? s.epoch : null)
  const [message, setMessage] = useState<string | null>(null)
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const stop = hostStore.subscribe((now, before) => {
      const same = now.link === 'open' && before.link === 'open' && now.home === before.home && now.epoch === before.epoch
      if (same && now.hex === before.hex) return
      const finished = same && before.hex === 'installing' && (now.hex === 'ready' || now.hex === 'failed')
      clearTimeout(timer)
      if (!finished) return setMessage(null)
      setMessage(now.hex === 'ready' ? 'Hex is ready. Press ⌃⌘V in chat to dictate.' : 'Hex download failed. Retry in Settings → Audio & Voice.')
      timer = setTimeout(() => setMessage(null), 8_000)
    })
    return () => { stop(); clearTimeout(timer) }
  }, [])

  return (
    <div role="status" className="pointer-events-none fixed right-4 bottom-4 z-[95] flex max-w-[clamp(14rem,22vw,20rem)] flex-col items-end gap-2">
      {opening !== null ? <StartingChat key={opening} /> : null}
      {message ? <p className={notice}>{message}</p> : null}
    </div>
  )
}
