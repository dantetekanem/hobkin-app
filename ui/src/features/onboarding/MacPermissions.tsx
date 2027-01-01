import { useLayoutEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button.tsx'
import { useNoticePermission } from '@/features/notifications/permission.ts'
import { askForAccess, canAsk, readAccess, type MacAccess } from './mac-permissions.ts'

const status = {
  granted: 'Allowed', denied: 'Not allowed', prompt: 'Not asked', unknown: 'Could not check',
  missing: 'No microphone found', unavailable: 'Unavailable here', off: 'Not enabled', settings: 'Check System Settings',
}

interface Props {
  revision: number
  disabled: boolean
  onBusy: (busy: boolean) => void
}

export function MacPermissions({ revision, disabled, onBusy }: Props) {
  const [mac, setMac] = useState<MacAccess | null>(null)
  const [asking, setAsking] = useState(false)
  const [waiting, setWaiting] = useState(false)
  const active = useRef<AbortController | null>(null)
  useLayoutEffect(() => {
    let current = true
    setMac(null)
    setWaiting(false)
    void readAccess().then(result => {
      if (!current || !result) return
      useNoticePermission.setState({ state: result.access.notifications })
      setMac(result)
    })
    return () => {
      current = false
      active.current?.abort()
    }
  }, [revision])

  if (!mac) return null
  const { microphone, notifications, screen } = mac.access
  const stop = () => {
    active.current?.abort()
    active.current = null
    setAsking(false)
    onBusy(false)
  }
  const ask = () => {
    if (disabled || active.current) return
    const attempt = new AbortController()
    const done = askForAccess(mac, attempt.signal, access => setMac({ ...mac, access }))
    setWaiting(!done)
    if (!done) return
    active.current = attempt
    setAsking(true)
    onBusy(true)
    void done.catch(() => {
      if (!attempt.signal.aborted) setWaiting(true)
    }).finally(() => { if (!attempt.signal.aborted) stop() })
  }

  return (
    <section aria-label="Mac permissions" className="space-y-1 border-b border-border px-2 pb-3 text-[12px] leading-snug text-muted-foreground">
      <div className="flex items-center justify-between gap-2">
        <h3 className="eyebrow">Mac permissions · Optional</h3>
        {asking ? (
          <Button variant="outline" size="sm" onClick={() => { setWaiting(true); stop() }}>Stop asking</Button>
        ) : canAsk(mac.access) && (
          <Button variant="outline" size="sm" disabled={disabled || waiting} onClick={event => {
            if (event.nativeEvent.isTrusted) ask()
          }}>Ask for permissions</Button>
        )}
      </div>
      <p role="status">
        Microphone: {status[microphone]} · Notifications: {status[notifications]} · Screen Recording: {status[screen]}
        {asking && ' · Waiting for your Mac…'}
        {waiting && ' · Finish any open request, then choose Look again.'}
      </p>
      {canAsk(mac.access) && <p>Choose what to allow for voice, alerts and dictation with screenshots. The mic may switch on briefly. Setup records nothing.</p>}
      {notifications === 'denied' && <p>Turn on Hobkin in System Settings › Notifications, then choose Look again.</p>}
      {(microphone === 'denied' || screen === 'settings') && <p>
        In System Settings › Privacy &amp; Security, allow Hobkin under {microphone === 'denied' && 'Microphone'}
        {microphone === 'denied' && screen === 'settings' && ' and '}{screen === 'settings' && 'Screen & System Audio Recording'}.
        {' '}Choose Look again or restart Hobkin if your Mac asks.
      </p>}
      <p>Files, local network and automation may still need approval when you use them.</p>
    </section>
  )
}
