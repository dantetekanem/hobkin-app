import { useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button.tsx'
import { refreshRemoteState, remoteOwner, useRemoteState } from '@/features/voice/RemoteVoiceBanner.tsx'
import { subscribeClock } from '@/lib/clock.ts'
import { hostStore, useHost } from '@/lib/host/index.ts'

type Attempt = { id: string; image: string; expiresAt: number; claim?: {deviceId:string; deviceName:string; sasCode:string; grants:string[]} }
export function RemoteVoiceSection() {
  const connected = useHost((state) => state.link === 'open')
  const current = useRemoteState(), [busy,setBusy] = useState(false), [note,setNote] = useState('')
  const [approvals,setApprovals] = useState(false), [attempt,setAttempt] = useState<Attempt | null>(null)
  const [origin,setOrigin] = useState('https://api.hobkin.dev'), [name,setName] = useState('My Mac'), [credentialType,setCredentialType] = useState('challengeToken')
  const secret = useRef<HTMLInputElement>(null), version = useRef(0), working = useRef(false)
  useEffect(() => {
    void refreshRemoteState({ force: true })
  }, [])
  useEffect(() => {
    ++version.current; working.current = false; setBusy(false); setAttempt(null); setApprovals(false); setNote(''); if (secret.current) secret.current.value = ''
    return () => { ++version.current }
  },[current?.registration?.hostDeviceId, current?.enabled])
  useEffect(() => {
    if (!attempt) return
    const timer = setTimeout(() => { setAttempt(null); setNote('Pairing expired. Open a new QR code to try again.') },Math.max(0,attempt.expiresAt-Date.now()))
    return () => clearTimeout(timer)
  },[attempt])
  const parseClaim = (id: string, expiresAt: number, claim: Record<string, unknown>) => {
    if (claim.id !== id || typeof claim.deviceId !== 'string' || typeof claim.deviceName !== 'string' || typeof claim.sasCode !== 'string' || !/^\d{3}-\d{3}$/.test(claim.sasCode) || Date.now() >= expiresAt) return null
    if (!Array.isArray(claim.grants) || !claim.grants.length || !claim.grants.every(g => typeof g === 'string')) return null
    return { deviceId: claim.deviceId, deviceName: claim.deviceName, sasCode: claim.sasCode, grants: claim.grants }
  }
  useEffect(() => {
    if (!attempt || attempt.claim || !connected) return
    let cancelled = false
    let pending = false
    const attemptId = attempt.id, expiresAt = attempt.expiresAt, generation = version.current
    const poll = () => {
      if (cancelled || pending || working.current || Date.now() >= expiresAt || hostStore.getState().link !== 'open') return
      pending = true
      void remoteOwner({ action: 'inspect', id: attemptId })
        .then((result) => {
          if (cancelled || generation !== version.current) return
          const parsed = parseClaim(attemptId, expiresAt, result)
          if (parsed) {
            setNote('')
            setAttempt(prev => (prev && prev.id === attemptId && !prev.claim ? { ...prev, claim: parsed } : prev))
          }
        })
        .catch(() => {
          // Not claimed yet; keep waiting until scanned or expired.
        })
        .finally(() => { pending = false })
    }
    const stop = subscribeClock(2000, poll)
    return () => { cancelled = true; stop() }
  }, [attempt?.id, attempt?.claim, attempt?.expiresAt, connected])
  async function act(body: Record<string, unknown>, done?: (result: Record<string,unknown>)=>void) {
    if (working.current) return
    const generation = version.current; working.current = true; setBusy(true); setNote('')
    try { const result = await remoteOwner(body); if (generation === version.current) done?.(result) }
    catch { if (generation === version.current) setNote(body.action === 'inspect' ? 'No verified claim available. Scan the QR code on your phone, or start a new pairing.' : 'Request was refused or could not be verified. Check the current state before trying again.') }
    finally { if (generation === version.current) { working.current = false; setBusy(false); void refreshRemoteState() } }
  }
  const open = () => void act({action:'open',allowApprovals:approvals}, qr => {
    if (typeof qr.id !== 'string' || typeof qr.expiresAt !== 'number' || typeof qr.image !== 'string' || !qr.image.startsWith('data:image/png;base64,')) throw Error('Invalid QR')
    setAttempt({id:qr.id,expiresAt:qr.expiresAt,image:qr.image})
  })
  const inspect = () => attempt && void act({action:'inspect',id:attempt.id}, claim => {
    const parsed = parseClaim(attempt.id, attempt.expiresAt, claim)
    if (!parsed) throw Error('Invalid claim')
    setAttempt({...attempt,claim:parsed})
  })
  const confirm = () => attempt?.claim && void act({action:'confirm',id:attempt.id,deviceId:attempt.claim.deviceId,sasCode:attempt.claim.sasCode,sasMatches:true},() => { setAttempt(null); setApprovals(false); setNote('Device paired.') })
  const cancel = () => { if (attempt) { void act({action:'cancel',id:attempt.id}); setAttempt(null) } }
  const input = 'rounded-lg border border-input bg-background px-2 py-1.5'
  return <section aria-label="Remote voice access" className="flex min-w-0 flex-col gap-3 rounded-2xl bg-surface p-4 text-[13px]">
    <header><h3 className="font-medium">Remote voice access</h3><p className="text-muted-foreground">Pair an iPhone to use voice while this Mac is awake and connected.</p></header>
    {!current ? <p role="status">Unavailable — no confirmed owner connection to protected remote settings.</p> : <>
      <p role="status">{!current.enabled ? 'Remote access disabled on this Mac.' : !current.registration ? 'This Mac is not registered.' : current.active ? `Remote Active: ${current.active.deviceName} (${current.active.mode === 'relay_audio' ? 'encrypted relay audio' : 'direct Gemini voice'}).` : current.relay === 'online' ? 'Relay connected. No active remote lease.' : current.relay === 'connecting' ? 'Connecting to the relay…' : 'Relay offline. No live remote access.'}</p>
      {!current.registration && current.enabled && <form className="flex flex-wrap items-end gap-3" onSubmit={e => {
        e.preventDefault(); if (!secret.current || working.current) return
        const value = secret.current.value; secret.current.value = ''; void act({action:'register',apiBaseUrl:origin,deviceName:name,[credentialType]:value})
      }}>
        <label className="flex flex-col gap-1">API origin<input type="url" required value={origin} onChange={e => setOrigin(e.target.value)} className={input}/></label>
        <label className="flex flex-col gap-1">Mac name<input required maxLength={120} value={name} onChange={e => setName(e.target.value)} className={input}/></label>
        <label className="flex flex-col gap-1">Registration credential<select className={input} value={credentialType} onChange={e => { setCredentialType(e.target.value); if (secret.current) secret.current.value = '' }}><option value="challengeToken">One-time challenge</option><option value="accountBearer">Account bearer</option></select></label>
        <label className="flex flex-col gap-1">{credentialType === 'challengeToken' ? 'Challenge token' : 'Account bearer token'}<input ref={secret} required type="password" autoComplete="off" maxLength={4096} className={input}/></label>
        <Button type="submit" size="sm" disabled={busy}>Register this Mac</Button>
        <p className="w-full text-muted-foreground">The credential is sent to the origin shown above for registration only. It is not saved.</p>
      </form>}
      {current.registration && current.enabled && <>
        <p>Registered with {current.registration.apiBaseUrl}.</p>
        {!attempt ? <div className="flex flex-wrap items-center gap-3">
          <label><input type="checkbox" checked={approvals} onChange={e => setApprovals(e.target.checked)} disabled={busy}/> Allow this phone to approve specific actions with Face ID</label>
          <Button size="sm" variant="secondary" disabled={busy} onClick={open}>Pair an iPhone</Button>
        </div> : <div className="flex flex-col items-start gap-2">
          {!attempt.claim ? <><img src={attempt.image} alt="Scan this pairing QR code with the iPhone app" width={280} height={280} className="max-w-full bg-white p-4 [image-rendering:pixelated]"/>
            <p>Scan with the iPhone app. This code expires at {new Date(attempt.expiresAt).toLocaleTimeString()}.</p>
            <Button size="sm" disabled={busy} onClick={inspect}>I scanned it — show verification code</Button></> : <>
            <p>Compare this code with the one on <strong>{attempt.claim.deviceName}</strong>. If either code differs, cancel.</p>
            <output aria-label="Mac verification code" className="font-mono text-2xl tracking-wide">{attempt.claim.sasCode}</output>
            <p>Grants: {attempt.claim.grants.map(g => g === 'agents_read' ? 'agent status' : g === 'approvals' ? 'Face ID approvals' : g).join(', ')}.</p>
            <Button size="sm" disabled={busy} onClick={confirm}>The codes match — approve device</Button></>}
          <Button size="sm" variant="outline" disabled={busy} onClick={cancel}>Cancel pairing</Button>
        </div>}
        <div><h4 className="font-medium">Paired devices</h4>{current.devices.length === 0 ? <p>No devices paired.</p> : <ul>{current.devices.map(d => <li key={d.deviceId} className="flex items-center justify-between gap-2 py-1"><span>{d.name} · {d.grants.join(', ')}</span><Button size="sm" variant="outline" disabled={busy} onClick={() => void act({action:'revoke',deviceId:d.deviceId})}>Revoke {d.name}</Button></li>)}</ul>}</div>
      </>}
      {current.registration && current.enabled && <div><Button size="sm" variant="destructive" onClick={() => { void remoteOwner({action:'kill'}).catch(() => setNote('Could not verify kill. Check remote access state.')).finally(() => void refreshRemoteState()) }}>Kill Remote Access</Button></div>}
      {current.pendingRevocations.length > 0 && <div role="status" className="flex flex-wrap items-center gap-2"><span>{current.pendingRevocations.length} server revocation(s) unresolved. Locally revoked devices cannot connect.</span><Button size="sm" variant="outline" disabled={busy} onClick={() => void act({action:'retry'})}>Retry server revocation</Button></div>}
    </>}
    {note && <p role="status">{note}</p>}
  </section>
}
