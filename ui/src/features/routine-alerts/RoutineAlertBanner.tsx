import { Bell } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import type { RoutineAlert, RoutineAlertAction } from './controller.ts'
import { startRoutineAlerts } from './live.ts'

// The shell can focus an exact committed banner, not dispatch a response.
const committed = new WeakMap<HTMLElement, RoutineAlert>()
export const committedRoutineAlert = (node: HTMLElement) => committed.get(node)
const occurrenceKeys = new WeakMap<RoutineAlert, number>()
let nextOccurrenceKey = 1
function occurrenceKey(alert: RoutineAlert) {
  if (!occurrenceKeys.has(alert)) occurrenceKeys.set(alert, nextOccurrenceKey++)
  return occurrenceKeys.get(alert)!
}

export function RoutineAlertBanner() {
  const [alert, setAlert] = useState<RoutineAlert | null>(null)
  const banner = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    const node = banner.current
    if (!node || !alert) return
    committed.set(node, alert)
    return () => { committed.delete(node) }
  }, [alert])
  const connection = useRef<ReturnType<typeof startRoutineAlerts> | null>(null)
  useEffect(() => {
    const live = startRoutineAlerts(setAlert)
    connection.current = live
    return () => { connection.current = null; live.stop() }
  }, [])
  if (!alert) return null
  const act = (action: RoutineAlertAction) => {
    void connection.current?.act(action, alert).catch(error => toast.error(error instanceof Error ? error.message : 'Could not answer the focus check.'))
  }
  const generic = alert.kind === 'routine'
  return (
    <aside key={occurrenceKey(alert)} ref={banner} data-routine-alert-banner aria-label={generic ? 'Routine alert' : 'Focus check'} className="fixed right-4 top-14 z-[100] w-[min(390px,calc(100%-2rem))] rounded-xl border border-border border-t-4 border-t-amber-600 bg-popover px-5 py-4 text-popover-foreground shadow-lg">
      <div role="status" aria-live="polite" aria-atomic="true">
        <div className="flex items-center gap-2 text-sm font-semibold"><Bell aria-hidden="true" size={18} className="text-amber-600" />{generic ? 'Routine alert' : 'Focus check'}<span className="ml-auto font-normal text-muted-foreground">{Date.now() - alert.at < 60_000 ? 'Just now' : `${Math.floor((Date.now() - alert.at) / 60_000)} min ago`}</span></div>
        <h2 className="mt-3 text-lg font-semibold leading-tight break-words">{alert.title}</h2>
        <p className="mt-2 whitespace-pre-wrap break-words text-sm">{alert.body}</p>
      </div>
      <div className="mt-4 flex flex-wrap items-center gap-2 text-xs font-medium">
        <button type="button" className="rounded-md bg-primary px-3 py-2 text-primary-foreground focus-visible:outline focus-visible:outline-2" data-routine-alert-response={generic ? 'dismiss' : 'still'} onClick={event => { if (event.isTrusted) act('still-on-task') }}>{generic ? 'Dismiss' : 'Still on task'}</button>
        {!generic && <>
          <button type="button" className="rounded-md border border-border px-3 py-2 focus-visible:outline focus-visible:outline-2" data-routine-alert-response="snooze" onClick={event => { if (event.isTrusted) act('snooze') }}>Snooze 30 min</button>
          <button type="button" className="rounded-md px-3 py-2 focus-visible:outline focus-visible:outline-2" data-routine-alert-response="end" onClick={event => { if (event.isTrusted) act('end') }}>End focus block</button>
        </>}
      </div>
    </aside>
  )
}
