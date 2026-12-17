import { reloadWhenSafe } from './window-updates.ts'

export function watchDevRevision() {
  let current = document.querySelector<HTMLMetaElement>('meta[name="hobkin-dev-revision"]')?.content
  if (!current) return
  const ending = new AbortController()
  let timer: ReturnType<typeof setTimeout>
  const check = async () => {
    try {
      const response = await fetch('/__hobkin_dev_revision', {
        cache: 'no-store', signal: AbortSignal.any([ending.signal, AbortSignal.timeout(2000)]),
      })
      const latest = response.ok ? await response.text() : ''
      if (!ending.signal.aborted && /^[a-f0-9-]{36}:\d+$/u.test(latest) && current !== latest) {
        current = latest
        reloadWhenSafe()
      }
    } catch { /* Vite can be unavailable; don't reload the running window into an error page. */ }
    if (!ending.signal.aborted) timer = setTimeout(check, 750)
  }
  timer = setTimeout(check, 750)
  return () => { ending.abort(); clearTimeout(timer) }
}
