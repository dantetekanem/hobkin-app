import { execFile } from 'node:child_process'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { check, isObject, parseWireObject, uuid } from '#shared/remote/canonical.ts'
import { refusalFor } from '../access.ts'
import { type RemoteIdentity, type RemotePin } from './identity.ts'
import { type RemoteMode, type RemotePeer, type RemoteVoiceLeases } from './leases.ts'
import { RemotePairing } from './pairing.ts'
import { signedDeviceRequest } from './relay.ts'

interface AccessOptions {
  leases: RemoteVoiceLeases
  registry: { pairedDevices(): readonly RemotePin[]; pinFor(id: string): RemotePin | null; revoke(id: string): Promise<void>; isDisabled(): boolean; disable(): Promise<void>; pendingRevocations?(): readonly string[]; acknowledgeRevoke?(id: string): Promise<void> }
  invalidateSession(id: string): void
  request(method: string, path: string): Promise<unknown>
  allowed?(): boolean
  onKill?(): void
}
export class RemoteAccess {
  #o: AccessOptions; #denied = new Set<string>(); #pending = new Set<string>(); #off = false
  constructor(options: AccessOptions) { this.#o = options; for (const id of options.registry.pendingRevocations?.() ?? []) this.#pending.add(id) }
  admit(peer: Omit<RemotePeer,'grants'> & {grants?: readonly string[]}, mode: RemoteMode) {
    const {registry,leases,allowed} = this.#o, pin = registry.pinFor(peer.deviceId)
    check((allowed?.() ?? true) && pin && !this.#off && !registry.isDisabled() && !this.#denied.has(peer.deviceId))
    const grants = peer.grants ?? pin.grants; check(grants.every(g => pin.grants.includes(g)))
    return leases.acquireRemote({...peer, grants}, mode)
  }
  state() {
    const {registry,leases} = this.#o, lease = leases.active
    const active = lease?.principal.kind === 'remote' && lease.mode !== 'local' ? { deviceId:lease.principal.deviceId, deviceName:registry.pinFor(lease.principal.deviceId)?.name || lease.principal.deviceId, mode:lease.mode, leaseId:lease.id, talking:leases.isTalking } : null
    return { active, enabled: !this.#off && !registry.isDisabled(), pendingRevocations: [...this.#pending] }
  }
  #fence(id: string) {
    this.#denied.add(id)
    const {leases,invalidateSession} = this.#o, active = leases.active
    if (active?.principal.kind === 'remote' && active.principal.deviceId === id) leases.release(active, 'revoked')
    invalidateSession(id)
  }
  async #delete(id: string) {
    try {
      await this.#o.request('DELETE', '/api/v1/devices/' + uuid(id))
      await this.#o.registry.acknowledgeRevoke?.(id); this.#pending.delete(id)
    } catch { /* Fenced locally. Retry only this admin operation by explicit request. */ }
  }
  async revoke(id: string) {
    check(this.#o.registry.pairedDevices().some(p => p.deviceId === uuid(id)))
    this.#fence(id); await this.#o.registry.revoke(id); this.#pending.add(id); await this.#delete(id)
  }
  async killAll() {
    this.#off = true
    const ids = this.#o.registry.pairedDevices().map(p => p.deviceId)
    for (const id of ids) this.#fence(id)
    this.#o.onKill?.()
    await this.#o.registry.disable()
    for (const id of ids) {
      // Production disables and tombstones the full set in one transaction. Injected registries
      // may implement these operations separately; never try the server before all local fences.
      if (!this.#o.registry.pendingRevocations?.().includes(id)) await this.#o.registry.revoke(id)
      this.#pending.add(id)
    }
    await this.retryRevocations()
  }
  async retryRevocations() { for (const id of [...this.#pending]) await this.#delete(id) }
}

// Core Image creates the QR entirely on this Mac. Only the constant program is in argv;
// the short-lived claim code and pin fields arrive on stdin and are never logged or cached.
const QR_PROGRAM = `ObjC.import('AppKit'); ObjC.import('Quartz');
const input=$.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile;
const f=$.CIFilter.filterWithName('CIQRCodeGenerator'); f.setValueForKey(input,'inputMessage');
const rep=$.NSCIImageRep.imageRepWithCIImage(f.outputImage); const image=$.NSImage.alloc.initWithSize(rep.size);
image.addRepresentation(rep); const b=$.NSBitmapImageRep.imageRepWithData(image.TIFFRepresentation);
ObjC.unwrap(b.representationUsingTypeProperties($.NSBitmapImageFileTypePNG,$({})).base64EncodedStringWithOptions(0))`
function renderQr(payload: object): Promise<string> {
  return new Promise((resolve,reject) => {
    const child = execFile('/usr/bin/osascript', ['-l','JavaScript','-e',QR_PROGRAM], {timeout:4000, maxBuffer:131072}, (error,out) => {
      const data = out.trim(); if (error || !/^iVBORw0KGgo[A-Za-z\d+/]+=*$/.test(data)) reject(Error('Local QR rendering unavailable'))
      else resolve('data:image/png;base64,' + data)
    }); child.stdin?.on('error', () => {}); child.stdin?.end(JSON.stringify(payload))
  })
}
interface OwnerOptions {
  identity: RemoteIdentity; leases: RemoteVoiceLeases; isCurrentHome(): boolean
  allowLoopbackApi?:boolean
  onKill(): void
  onTakeover?(windowId:string,leaseId:string):void
  invalidateSession(id: string): void; onRegistered(): void; relayState(): 'offline'|'connecting'|'online'
}
export class RemoteOwnerControl {
  readonly identity: RemoteIdentity; readonly access: RemoteAccess
  #o: OwnerOptions; #pairing?: RemotePairing; #view?: Awaited<ReturnType<RemotePairing['inspect']>>; #pairId?: string
  constructor(options: OwnerOptions) {
    this.#o = options; this.identity = options.identity
    this.access = new RemoteAccess({registry:this.identity, leases:options.leases, invalidateSession:options.invalidateSession, onKill:options.onKill, allowed:options.isCurrentHome, request:(method,path) => this.#request(method,path)})
  }
  async #request(method: string, path: string, data?: Record<string, unknown>) {
    const r = this.identity.registration; check(r && (!r.apiBaseUrl.startsWith('http:') || this.#o.allowLoopbackApi) && this.#o.isCurrentHome())
    return signedDeviceRequest({origin:r.apiBaseUrl, deviceId:r.hostDeviceId, sign:this.identity.sign}, method, path, data, AbortSignal.timeout(10_000))
  }
  async run(body: unknown) {
    const o = this.#o, identity = this.identity; check(isObject(body) && o.isCurrentHome())
    const status = () => ({...this.access.state(), relay:o.relayState(), registration:identity.registration, devices:identity.pairedDevices().map(p => ({deviceId:p.deviceId,name:p.name ?? p.deviceId,grants:p.grants}))})
    switch (body.action) {
      case 'state': return status()
      case 'takeover': {
        const active=this.access.state().active; check(active && o.onTakeover && active.leaseId===uuid(body.leaseId)); o.onTakeover(uuid(body.windowId),active.leaseId); return status()
      }
      case 'register': {
        check(typeof body.deviceName === 'string' && (body.apiBaseUrl === undefined || typeof body.apiBaseUrl === 'string') && (body.accountBearer === undefined || typeof body.accountBearer === 'string') && (body.challengeToken === undefined || typeof body.challengeToken === 'string'))
        await identity.registerHost({deviceName:body.deviceName, apiBaseUrl:body.apiBaseUrl, accountBearer:body.accountBearer,challengeToken:body.challengeToken},o.isCurrentHome, o.allowLoopbackApi===true); if (o.isCurrentHome()) o.onRegistered(); return status()
      }
      case 'open': {
        const r = identity.registration; check(r && this.access.state().enabled && typeof body.allowApprovals === 'boolean')
        this.#pairing?.cancel(); this.#pairId = undefined; this.#view = undefined
        const pairing: RemotePairing = new RemotePairing({host:{deviceId:r.hostDeviceId,...identity.publicKeys,sign:identity.sign},
          allowed:() => o.isCurrentHome() && this.access.state().enabled && this.#pairing === pairing,
          api:{open:async caps => (await this.#request('POST','/api/v1/pairings',{capabilities:caps})).json(), status:async id => (await this.#request('GET','/api/v1/pairings/'+id)).json(), approve:async (id,sig) => (await this.#request('POST',`/api/v1/pairings/${id}/approve`, {approval_signature:sig})).json()},
          pinApproved:(pin,name,current) => identity.pinApproved({...pin,name},current)})
        this.#pairing = pairing
        const qr = await pairing.open({allowApprovals:body.allowApprovals}); this.#pairId = qr.id
        const image = await renderQr(qr.payload); check(o.isCurrentHome() && this.#pairing === pairing && Date.now() < qr.expiresAt); return {id:qr.id,expiresAt:qr.expiresAt,image}
      }
      case 'inspect': {
        const p = this.#pairing; check(p && this.#pairId === uuid(body.id))
        const view = await p.inspect(uuid(body.id)); check(this.#pairing === p); this.#view = view; return view
      }
      case 'confirm': {
        const view = this.#view, p = this.#pairing; check(p && view && body.id === view.id && body.deviceId === view.deviceId && body.sasCode === view.sasCode && typeof body.sasMatches === 'boolean')
        await p.confirm(view, {sasMatches:body.sasMatches}); return status()
      }
      case 'cancel': {
        check(body.id === this.#pairId && this.#pairId); this.#pairing?.cancel(); this.#pairing = undefined; this.#view = undefined; const id = this.#pairId; this.#pairId = undefined
        await this.#request('POST',`/api/v1/pairings/${id}/reject`,{}); return status()
      }
      case 'revoke': await this.access.revoke(uuid(body.deviceId)); return status()
      case 'retry': await this.access.retryRevocations(); return status()
      case 'kill': this.#pairing?.cancel(); this.#pairing = undefined; this.#view = undefined; this.#pairId = undefined; await this.access.killAll(); return status()
      default: throw Error('Unknown owner operation')
    }
  }
}

export function remoteVoiceOwnerHttp(o: {token: string; origins: readonly string[]; home: string; control(): RemoteOwnerControl | null}) {
  return (req: IncomingMessage, res: ServerResponse): boolean => {
    if (req.url !== '/remote-voice/owner') return false
    const {origin} = req.headers, {remoteAddress,localPort} = req.socket
    const reply = (n: number, data?: unknown) => { if (!res.destroyed && !res.writableEnded) res.writeHead(n, {'cache-control':'no-store','content-type':'application/json'}).end(data === undefined ? '' : JSON.stringify(data)); return true }
    if (!origin || !o.origins.includes(origin) || !['127.0.0.1','::ffff:127.0.0.1'].includes(remoteAddress ?? '') || ![`127.0.0.1:${localPort}`,`localhost:${localPort}`].includes(req.headers.host ?? '')) return reply(403)
    res.setHeader('Access-Control-Allow-Origin',origin); res.setHeader('Vary','Origin')
    if (req.method === 'OPTIONS') { res.setHeader('Access-Control-Allow-Methods','POST'); res.setHeader('Access-Control-Allow-Headers','Authorization,Content-Type,X-Hobkin-Home'); return reply(204) }
    if (req.method !== 'POST') return reply(405)
    if (!req.headers.authorization?.startsWith('Bearer ') || refusalFor({origin,token:req.headers.authorization.slice(7)},o)) return reply(401)
    if (req.headers['x-hobkin-home'] !== encodeURIComponent(o.home)) return reply(409)
    if (req.headers['content-type']?.split(';')[0] !== 'application/json') return reply(415)
    const cap = 8192; if (Number(req.headers['content-length']) > cap) return reply(413)
    const captured = o.control(); if (!captured) return reply(503)
    let length = 0; const chunks: Buffer[] = []
    const timer = setTimeout(() => { reply(408); req.destroy() }, 3000); timer.unref()
    res.once('close', () => { clearTimeout(timer); chunks.length = 0 })
    req.on('error', () => reply(400)); req.on('data',(chunk: Buffer) => {
      length += chunk.length; if (length > cap) { reply(413); req.destroy(); return }; chunks.push(chunk)
    }); req.once('end',() => {
      clearTimeout(timer); if (res.writableEnded || res.destroyed) return
      try {
        check(o.control() === captured); const body = parseWireObject(Buffer.concat(chunks)); chunks.length = 0
        void captured.run(body).then(data => { if (o.control() === captured) reply(200,data); else reply(409) }, () => reply(409))
      } catch { reply(400) }
    }); return true
  }
}
