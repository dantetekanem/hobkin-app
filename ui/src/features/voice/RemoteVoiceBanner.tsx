import { useEffect, useState, useSyncExternalStore } from 'react'
import { useVoice, voiceWindowCredential } from './store.ts'
import { Button } from '@/components/ui/button.tsx'
import { confirmedHomeForAddress, getLiveHostAddress, hostStore } from '@/lib/host/client.ts'

interface Active { deviceId: string; deviceName: string; mode: 'gemini_ephemeral'|'relay_audio'; leaseId: string }
interface State {
  active: Active | null; enabled: boolean; registration: {hostDeviceId: string; apiBaseUrl: string} | null
  relay: 'online'|'connecting'|'offline'; pendingRevocations: string[]; devices: {deviceId:string;name:string;grants:string[]}[]
}
const record = (v: unknown): v is Record<string,unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const strings = (v:unknown): v is string[] => Array.isArray(v) && v.every(x => typeof x === 'string')
function state(value: unknown): value is State {
  if (!record(value)) return false
  const {active,enabled,registration,relay,pendingRevocations,devices} = value
  return typeof enabled === 'boolean' && (relay === 'offline' || relay === 'online' || relay === 'connecting') && strings(pendingRevocations) &&
    (registration === null || (record(registration) && typeof registration.apiBaseUrl === 'string' && typeof registration.hostDeviceId === 'string')) &&
    (active === null || (record(active) && typeof active.deviceId === 'string' && typeof active.deviceName === 'string' && typeof active.leaseId === 'string' && (active.mode === 'relay_audio' || active.mode === 'gemini_ephemeral'))) &&
    Array.isArray(devices) && devices.every(d => record(d) && typeof d.name === 'string' && typeof d.deviceId === 'string' && strings(d.grants))
}
/** Only the authenticated main connection's current home. Never use a stale discovery/cache hint or
 * let a credential follow a redirect, and never send a provider key or account token to the relay. */
export async function remoteOwner(action: Record<string,unknown>): Promise<Record<string,unknown>> {
  const address = getLiveHostAddress(), home = address && confirmedHomeForAddress(address)
  if (!address || !home) throw Error('Connect to the Mac first.')
  const url = new URL(address.url)
  if (url.protocol !== 'ws:' || !['127.0.0.1','localhost'].includes(url.hostname) || url.username || url.password || url.pathname !== '/' || url.hash || url.search) throw Error('Not a local owner connection.')
  const response = await fetch('http://' + url.host + '/remote-voice/owner', {method:'POST', redirect:'error', credentials:'omit', cache:'no-store', signal:AbortSignal.timeout(25_000), headers:{'Content-Type':'application/json',Authorization:`Bearer ${address.token}`,'X-Hobkin-Home':encodeURIComponent(home)},body:JSON.stringify(action)})
  if (!response.ok) throw Error('Remote access is unavailable, the request was refused, or the pairing has expired.')
  const result: unknown = await response.json()
  if (address !== getLiveHostAddress() || confirmedHomeForAddress(address) !== home || !record(result)) throw Error('The owner connection changed.')
  return result
}

let snapshot: State | null = null, refreshId = 0, timer: ReturnType<typeof setTimeout> | undefined, unsubscribeHost: (()=>void) | undefined
const listeners = new Set<()=>void>()
function publish(value: State | null) { snapshot = value; for (const fn of listeners) fn() }
export async function refreshRemoteState() {
  clearTimeout(timer); const id = ++refreshId
  if (!getLiveHostAddress()) { publish(null); return }
  try { const value = await remoteOwner({action:'state'}); if (!state(value)) throw Error('Invalid state'); if (refreshId === id) publish(value) }
  catch { if (refreshId === id) publish(null) }
  finally { if (refreshId === id && listeners.size) timer = setTimeout(() => void refreshRemoteState(), snapshot?.registration ? 1500 : 10_000) }
}
function subscribe(fn: ()=>void) {
  listeners.add(fn)
  if (listeners.size === 1) {
    unsubscribeHost = hostStore.subscribe((s,p) => { if (s.home !== p.home || s.epoch !== p.epoch || s.link !== p.link) { publish(null); void refreshRemoteState() } })
    void refreshRemoteState()
  }
  return () => { listeners.delete(fn); if (!listeners.size) { ++refreshId; clearTimeout(timer); unsubscribeHost?.(); snapshot = null } }
}
export const useRemoteState = () => useSyncExternalStore(subscribe, () => snapshot, () => null)

export function RemoteVoiceBanner() {
  const current = useRemoteState(), active = current?.active, [error,setError] = useState('')
  const [working,setWorking] = useState(false)
  useEffect(() => setError(''),[active?.leaseId])
  const banner = 'fixed right-4 top-12 z-50 flex max-w-[min(92vw,42rem)] flex-wrap items-center justify-between gap-3 rounded-xl border bg-background px-4 py-2 text-sm shadow-md'
  if (!active) return current?.pendingRevocations.length ? <aside role="status" className={banner}>Access revoked on this Mac. Server revocation pending; retry in Remote voice settings.</aside> : null
  const revoke = async () => {
    setWorking(true); setError('')
    try { await remoteOwner({action:'revoke',deviceId:active.deviceId}) } catch { setError('Could not verify revocation. Check Remote voice in Settings.') }
    finally { await refreshRemoteState(); setWorking(false) }
  }
  const takeover = async () => {
    setWorking(true); setError('')
    try {
      await remoteOwner({action:'takeover',windowId:voiceWindowCredential(),leaseId:active.leaseId})
      await useVoice.getState().start()
    } catch { setError('The live session changed, or local voice is unavailable.') }
    finally { await refreshRemoteState(); setWorking(false) }
  }
  return <aside aria-label="Remote Active" className={banner}>
    <span role="status"><strong>Remote Active</strong> · {active.deviceName} · {active.mode === 'relay_audio' ? 'Encrypted relay audio' : 'Direct Gemini voice'}</span>
    <Button size="sm" variant="outline" disabled={working} onClick={() => void takeover()}>Take over on this Mac</Button>
    <Button size="sm" variant="outline" disabled={working} onClick={() => void revoke()}>Revoke device</Button>
    {error && <span role="alert">{error}</span>}
  </aside>
}
