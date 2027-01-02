import { execFileSync } from 'node:child_process'
import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from 'node:crypto'
import { closeSync, constants, lstatSync, mkdirSync, openSync, readFileSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { isDeepStrictEqual } from 'node:util'
import { check, ed25519PrivateKey, hex, isObject, parseWireObject, rawPublicKey, signEd25519, uuid, x25519PrivateKey } from '#shared/remote/canonical.ts'
import { E2eeHandshake } from '#shared/remote/e2ee.ts'
import { noticePhone, type NoticePhone } from '#shared/remote/notices.ts'

const protection = Object.freeze({ deviceOnly: true, synchronizable: false, backedUp: false, ownerOnly: true } as const)
export interface RemoteProtectedStore {
  read(key: string): Promise<Uint8Array | null>
  write(key: string, bytes: Uint8Array, policy: typeof protection, previous?: Uint8Array | null): Promise<void>
}

// Keychain owns a random wrapping key; the CAS record below holds only authenticated ciphertext.
// Prefers the Data Protection Keychain when entitled; falls back cleanly to the macOS login
// Keychain (`WhenUnlockedThisDeviceOnly`, non-synchronizable) for unsigned/dev helpers when
// Security.framework returns -34018 (errSecMissingEntitlement), instead of writing plaintext.
// Neither the account bearer, a private key, nor a wrapping key is ever put in an argv or diagnostic.
const KEYCHAIN = String.raw`ObjC.import('Foundation'); ObjC.import('Security');
function run(args) {
  const native = k => ObjC.castRefToObject($[k]);
  const makeQuery = useDP => {
    const q = $.NSMutableDictionary.dictionary;
    q.setObjectForKey(native('kSecClassGenericPassword'), native('kSecClass'));
    q.setObjectForKey($('dev.hobkin.remote-voice.v1'), native('kSecAttrService'));
    q.setObjectForKey($(args[1]), native('kSecAttrAccount'));
    q.setObjectForKey(native('kCFBooleanFalse'), native('kSecAttrSynchronizable'));
    if(useDP) q.setObjectForKey(native('kCFBooleanTrue'), native('kSecUseDataProtectionKeychain'));
    q.setObjectForKey(native('kSecUseAuthenticationUIFail'), native('kSecUseAuthenticationUI'));
    return q;
  };
  if(args[0] === 'create') {
    const data = $.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile;
    if(Number(data.length) !== 32) throw Error('Invalid wrapping key');
    const add = useDP => {
      const q = makeQuery(useDP);
      q.setObjectForKey(data, native('kSecValueData'));
      q.setObjectForKey(native('kSecAttrAccessibleWhenUnlockedThisDeviceOnly'), native('kSecAttrAccessible'));
      return Number($.SecItemAdd(q, null));
    };
    let status = add(true);
    if(status === -34018) status = add(false);
    return 'status:' + status;
  }
  const read = useDP => {
    const q = makeQuery(useDP);
    q.setObjectForKey(native('kCFBooleanTrue'), native('kSecReturnData'));
    const item = Ref(), status = Number($.SecItemCopyMatching(q, item));
    return { status, item };
  };
  let res = read(true);
  if(res.status === -34018 || res.status === -25300) {
    const loginRes = read(false);
    if(loginRes.status === 0 || res.status === -34018) res = loginRes;
  }
  if(res.status !== 0) return 'status:' + res.status;
  return 'key:' + ObjC.unwrap(ObjC.castRefToObject(res.item[0]).base64EncodedStringWithOptions(0));
}`
function keychainWrapKey(account: string, creating: boolean): Buffer | null {
  const run = (op: string, key?: Buffer) => {
    try {
      return execFileSync('/usr/bin/osascript', ['-l', 'JavaScript', '-e', KEYCHAIN, op, account], {
        input: key,
        encoding: 'utf8',
        timeout: 5000,
        stdio: ['pipe', 'pipe', 'ignore'],
      }).trim()
    } catch {
      throw Error('Mac Keychain unavailable')
    }
  }
  let result = run('read')
  if (creating && result === 'status:-25300') {
    const key = randomBytes(32)
    try {
      const added = run('create', key)
      if (added === 'status:0') return Buffer.from(key)
      result = added === 'status:-25299' ? run('read') : added // Concurrent creation; use the winning item.
    } finally {
      key.fill(0)
    }
  }
  // A headless/unsigned helper may not have a data-protection Keychain entitlement. Fallback
  // ONLY on a brand new record; a locked/missing key for an encrypted registry is terminal.
  if (creating && ['status:-34018', 'status:-25291', 'status:-4'].includes(result)) return null
  if (!/^key:[A-Za-z0-9+/]{43}=$/.test(result)) throw Error('Mac Keychain locked or unavailable')
  const key = Buffer.from(result.slice(4), 'base64')
  check(key.length === 32)
  return key
}
const VAULT_HEADER = Buffer.from('hobkin-keychain-wrapped-v1\0')
export function wrapKeychainStore(
  local: RemoteProtectedStore,
  resolveKey: (account: string, creating: boolean) => Buffer | null = keychainWrapKey,
): RemoteProtectedStore {
  const wrapped = (v: Uint8Array) => Buffer.from(v).subarray(0, VAULT_HEADER.length).equals(VAULT_HEADER)
  const sealWithKey = (id: string, key: Buffer, plaintext: Uint8Array) => {
    const nonce = randomBytes(12), gcm = createCipheriv('aes-256-gcm', key, nonce)
    gcm.setAAD(Buffer.from(id))
    const ct = Buffer.concat([gcm.update(plaintext), gcm.final()])
    return Buffer.concat([VAULT_HEADER, nonce, gcm.getAuthTag(), ct])
  }
  const decrypt = (id: string, bytes: Uint8Array) => {
    if (!wrapped(bytes)) return bytes // Existing non-backed-up, owner-only fallback record.
    const raw = Buffer.from(bytes), key = resolveKey(id, false)
    check(key && raw.length >= VAULT_HEADER.length + 28)
    try {
      const i = VAULT_HEADER.length, gcm = createDecipheriv('aes-256-gcm', key, raw.subarray(i, i + 12))
      gcm.setAAD(Buffer.from(id))
      gcm.setAuthTag(raw.subarray(i + 12, i + 28))
      return Buffer.concat([gcm.update(raw.subarray(i + 28)), gcm.final()])
    } finally {
      key.fill(0)
    }
  }
  return {
    read: async (id) => {
      const b = await local.read(id)
      if (!b) return null
      if (!wrapped(b)) {
        // Transparently upgrade any pre-existing unwrapped record to Keychain-wrapped AES-256-GCM at rest.
        let key: Buffer | null = null
        try {
          key = resolveKey(id, true)
          if (key) {
            await local.write(id, sealWithKey(id, key, b), protection, b)
          }
        } catch {
          // Concurrent update or unavailable Keychain; still return verified plaintext without losing pairing.
        } finally {
          key?.fill(0)
        }
        return b
      }
      return decrypt(id, b)
    },
    write: async (id, bytes, policy, previous) => {
      const old = await local.read(id)
      check(old ? previous && Buffer.from(decrypt(id, old)).equals(previous) : previous == null)
      const key = resolveKey(id, !old || !wrapped(old))
      if (!key) {
        await local.write(id, bytes, policy, old)
        return
      }
      try {
        await local.write(id, sealWithKey(id, key, bytes), policy, old)
      } finally {
        key.fill(0)
      }
    },
  }
}
function keychainStore(local: RemoteProtectedStore): RemoteProtectedStore {
  return wrapKeychainStore(local)
}
function privateDirectory(folder: string) {
  mkdirSync(folder, { mode: 0o700, recursive: true })
  const stat = lstatSync(folder)
  check(stat.isDirectory() && stat.uid === process.getuid?.() && (stat.mode & 0o777) === 0o700)
}
function macDevice(folder: string): string {
  const system = (file: string, args: string[]) =>
    execFileSync(file, args, { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] })
  // Set and read back the filesystem's backup-exclusion attribute directly. Unlike invoking
  // tmutil this requires no Time Machine daemon (including on a headless Mac).
  const exclude = String.raw`ObjC.import('Foundation');function run(args){
    const url=$.NSURL.fileURLWithPath($(args[0])), key=$.NSURLIsExcludedFromBackupKey, value=Ref();
    if(!url.setResourceValueForKeyError($(true),key,null) || !url.getResourceValueForKeyError(value,key,null))return 'unavailable';
    return ObjC.unwrap(value[0]) ? 'excluded' : 'unavailable';
  }`
  check(system('/usr/bin/osascript', ['-l', 'JavaScript', '-e', exclude, folder]).trim() === 'excluded')
  const machine = /"IOPlatformUUID"\s*=\s*"([\da-f-]{36})"/i.exec(
    system('/usr/sbin/ioreg', ['-rd1', '-c', 'IOPlatformExpertDevice']),
  )?.[1]
  check(machine)
  return machine
}
function vaultFilePath({ home, headless = false }: { home: string; headless?: boolean }): string | null {
  try {
    if (process.platform === 'darwin' && !headless) {
      const support = join(realpathSync(homedir()), 'Library', 'Application Support')
      return join(support, 'dev.hobkin.remote-voice.noindex', 'remote-auth.sqlite')
    }
    const parent = realpathSync(home)
    return join(parent, 'remote-auth.v1', 'remote-auth.sqlite')
  } catch {
    return null
  }
}

function macStore(): RemoteProtectedStore {
  const support = join(realpathSync(homedir()), 'Library', 'Application Support'),
    folder = join(support, 'dev.hobkin.remote-voice.noindex')
  check(realpathSync(support) === support)
  privateDirectory(folder)
  const machine = macDevice(folder)
  return keychainStore(sqliteStore(folder, machine))
}
function headlessStore(home: string): RemoteProtectedStore {
  const parent = realpathSync(home), folder = join(parent, 'remote-auth.v1')
  privateDirectory(folder)
  // The entire directory (including every staging file / SQLite sidecar) is deliberately
  // omitted on backup AND restore, including in nested migration snapshots.
  const machine = process.platform === 'linux'
    ? readFileSync('/etc/machine-id', 'utf8').trim()
    : process.platform === 'darwin'
    ? macDevice(folder)
    : null
  check(machine)
  return sqliteStore(folder, machine)
}

function sqliteStore(folder:string,machine:string):RemoteProtectedStore {
  const uid=process.getuid?.()
  const file = join(folder, 'remote-auth.sqlite')
  const fd = openSync(file, constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW, 0o600); closeSync(fd)
  const f = lstatSync(file); check(f.isFile() && f.nlink === 1 && f.uid === uid && (f.mode & 0o777) === 0o600)
  const use = <T>(work: (db: DatabaseSync) => T): T => {
    const db = new DatabaseSync(file, { timeout: 2000 }); try {
      db.exec('PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS vault (id TEXT PRIMARY KEY, data BLOB NOT NULL)')
      return work(db)
    } finally { db.close() }
  }
  const id = (key: string) => createHash('sha256').update(machine + ':' + key).digest('hex')
  return {
    read: async key => use(db => {
      const row = db.prepare('SELECT data FROM vault WHERE id=?').get(id(key)); if (!row) return null
      check(row.data instanceof Uint8Array); return row.data
    }),
    write: async (key, bytes, _policy, previous) => use(db => {
      const result = previous ? db.prepare('UPDATE vault SET data=? WHERE id=? AND data=?').run(bytes, id(key), previous)
        : db.prepare('INSERT OR IGNORE INTO vault(id,data) VALUES(?,?)').run(id(key), bytes)
      check(Number(result.changes) === 1)
    }),
  }
}

export interface RemotePin { deviceId: string; name?: string; ed25519: string; x25519: string; grants: readonly string[] }
export interface Registration { hostDeviceId: string; apiBaseUrl: string }
export interface RegisterHostOptions { deviceName: string; apiBaseUrl?: string; accountBearer?: string; challengeToken?: string }
interface Vault { version: 1; ed: string; x: string; registration: Registration | null; pins: RemotePin[]; revoked: string[]; pending: string[]; disabled: boolean
  /** The phone that takes this Mac's notifications: the last one that said so. Missing in a record from before them. */
  notices?: { deviceId: string } & NoticePhone
}
export const DEFAULT_REMOTE_ORIGIN = 'https://api.hobkin.dev'
export function apiOrigin(input: string): string {
  const url = new URL(input); check(!url.username && !url.password && !url.hash && !url.search && url.pathname === '/')
  check(url.protocol === 'https:' || (url.protocol === 'http:' && ['localhost','127.0.0.1'].includes(url.hostname)))
  return url.origin
}
function verifiedPin(pin: unknown): RemotePin {
  check(isObject(pin) && Array.isArray(pin.grants) && pin.grants.length > 0 && pin.grants.every(g => ['voice','agents_read','chat','approvals'].includes(g)))
  check(pin.name === undefined || (typeof pin.name === 'string' && pin.name.length <= 120))
  return Object.freeze({ deviceId: uuid(pin.deviceId), ed25519: hex(pin.ed25519, 32), x25519: hex(pin.x25519, 32), grants: Object.freeze([...new Set<string>(pin.grants)].sort()), ...(pin.name ? {name: pin.name} : {}) })
}
function readVault(bytes: Uint8Array): Vault {
  const v = parseWireObject(bytes), reg = v.registration
  check(v.version === 1 && Array.isArray(v.pins) && Array.isArray(v.revoked) && Array.isArray(v.pending) && typeof v.disabled === 'boolean')
  check(reg === null || (isObject(reg) && typeof reg.apiBaseUrl === 'string' && apiOrigin(reg.apiBaseUrl) === reg.apiBaseUrl && uuid(reg.hostDeviceId)))
  const pins = v.pins.map(verifiedPin), revoked = v.revoked.map(uuid), pending = v.pending.map(uuid)
  check(pins.every(pin => !revoked.includes(pin.deviceId)) && new Set(pins.map(pin => pin.deviceId)).size === pins.length && pending.every(id => revoked.includes(id)))
  const notices = isObject(v.notices) ? {deviceId: uuid(v.notices.deviceId), ...noticePhone(v.notices)} : undefined
  check(!notices || pins.some(pin => pin.deviceId === notices.deviceId))
  return { version: 1, ed: hex(v.ed,32), x: hex(v.x,32), registration: reg && {hostDeviceId: uuid(reg.hostDeviceId), apiBaseUrl: String(reg.apiBaseUrl)}, pins, revoked, pending, disabled: v.disabled, ...(notices ? {notices} : {}) }
}

export class RemoteIdentity {
  #store: RemoteProtectedStore; #key: string; #v: Vault; #bytes: Uint8Array; #tail = Promise.resolve(); #failed = false; #registering = false
  #fenced = new Set<string>(); #killed = false
  readonly publicKeys: Readonly<{ ed25519: string; x25519: string }>
  /** What the ids of files on the phone are made with. The same after a restart, another on every Mac, and it tells nothing of the keys. */
  readonly fileSecret: Buffer
  private constructor(store: RemoteProtectedStore, key: string, bytes: Uint8Array) {
    this.#store = store; this.#key = key; this.#bytes = bytes; this.#v = readVault(bytes)
    this.fileSecret = Buffer.from(hkdfSync('sha256', Buffer.from(this.#v.ed, 'hex'), '', 'hobkin-remote-file-ids-v1', 32))
    this.publicKeys = Object.freeze({ ed25519: rawPublicKey(ed25519PrivateKey(Buffer.from(this.#v.ed,'hex'))).toString('hex'), x25519: rawPublicKey(x25519PrivateKey(Buffer.from(this.#v.x,'hex'))).toString('hex') })
  }
  /** Pure read-only check for an existing local Remote Voice vault; never creates directories or touches Keychain. */
  static hasVault({ home, headless = false }: { home: string; headless?: boolean }): boolean {
    const file = vaultFilePath({ home, headless })
    return file !== null && lstatSync(file, { throwIfNoEntry: false })?.isFile() === true
  }
  /**
   * Opens an existing Remote Voice identity for `home`, or returns `null` when no vault/entry exists yet.
   * Avoids creating `dev.hobkin.remote-voice.noindex` or a macOS Login Keychain entry on a fresh boot.
   */
  static async openIfPresent({ home, protectedStore, headless = false }: { home: string; protectedStore?: RemoteProtectedStore; headless?: boolean }): Promise<RemoteIdentity | null> {
    const key = 'remote-voice-v1:' + createHash('sha256').update(resolve(home)).digest('hex')
    if (protectedStore) {
      const bytes = await protectedStore.read(key)
      return bytes ? new RemoteIdentity(protectedStore, key, bytes) : null
    }
    if (!RemoteIdentity.hasVault({ home, headless })) return null
    const store = process.platform === 'darwin' && !headless ? macStore() : headlessStore(home)
    const bytes = await store.read(key)
    return bytes ? new RemoteIdentity(store, key, bytes) : null
  }
  static async open({ home, protectedStore, headless = false }: { home: string; protectedStore?: RemoteProtectedStore; headless?: boolean }) {
    const store=protectedStore ?? (process.platform === 'darwin' && !headless ? macStore() : headlessStore(home))
    const key = 'remote-voice-v1:' + createHash('sha256').update(resolve(home)).digest('hex')
    let bytes = await store.read(key)
    if (!bytes) {
      bytes = Buffer.from(JSON.stringify({version:1, ed:randomBytes(32).toString('hex'), x:randomBytes(32).toString('hex'), registration:null, pins:[], revoked:[], pending:[], disabled:false} satisfies Vault))
      await store.write(key, bytes, protection, null)
    }
    return new RemoteIdentity(store, key, bytes)
  }
  #edit(change: (v: Vault) => void, current: () => boolean = () => true) {
    const operation = this.#tail.then(async () => {
      check(!this.#failed)
      const next = structuredClone(this.#v); change(next)
      const bytes = Buffer.from(JSON.stringify(next)), checked = readVault(bytes)
      try {
        // A stale adapter must never roll a newer tombstone back. The native write also compares
        // atomically inside SQLite, covering another process between this read and write.
        const before = await this.#store.read(this.#key)
        check(before && Buffer.from(before).equals(this.#bytes))
      } catch { this.#failed = true; throw Error('Protected storage unavailable') }
      check(current())
      try { await this.#store.write(this.#key, bytes, protection, this.#bytes) } catch { this.#failed = true; throw Error('Protected storage unavailable') }
      this.#v = checked; this.#bytes = bytes
    }); this.#tail = operation.catch(() => {}); return operation
  }
  get registration() { return this.#v.registration ? {...this.#v.registration} : null }
  sign = (bytes: Uint8Array) => { check(!this.#failed); return signEd25519(Buffer.from(this.#v.ed, 'hex'), bytes) }
  isDisabled() { return this.#failed || this.#killed || this.#v.disabled }
  isRevoked(id: string) { return this.#fenced.has(id) || this.#v.revoked.includes(id) }
  pairedDevices() { return [...this.#v.pins] }
  pinFor(id: string) { return this.isDisabled() || this.isRevoked(id) ? null : this.#v.pins.find(p => p.deviceId === id) ?? null }
  createHostHandshake(pin: RemotePin) {
    const registered = this.registration, current = this.pinFor(pin.deviceId)
    check(current && registered && current.ed25519 === pin.ed25519 && current.x25519 === pin.x25519)
    return new E2eeHandshake({role:'host', deviceId:registered.hostDeviceId, pin:current, signingSeed:Buffer.from(this.#v.ed,'hex'), staticPrivate:Buffer.from(this.#v.x,'hex')})
  }
  pinApproved(pin: RemotePin, current: () => boolean = () => true) {
    const value = verifiedPin(pin)
    return this.#edit(v => {
      check(current() && !this.isDisabled() && !this.isRevoked(value.deviceId) && !v.pins.some(p => p.deviceId === value.deviceId || p.ed25519 === value.ed25519 || p.x25519 === value.x25519))
      v.pins.push(value)
    }, () => current() && !this.isDisabled() && !this.isRevoked(value.deviceId))
  }
  revoke(id: string) { this.#fenced.add(uuid(id)); return this.#edit(v => {
    v.pins = v.pins.filter(p => p.deviceId !== id); if (!v.revoked.includes(id)) v.revoked.push(id); if (!v.pending.includes(id)) v.pending.push(id)
    if (v.notices?.deviceId === id) delete v.notices
  }) }
  disable() { this.#killed = true; return this.#edit(v => {
    v.disabled = true
    for (const p of v.pins) { v.revoked.push(p.deviceId); v.pending.push(p.deviceId) }
    v.pins = []; delete v.notices
  }) }
  pendingRevocations() { return [...this.#v.pending] }
  /** Where notifications go, or null while no paired phone that may read the agents takes any. */
  get noticePhone(): NoticePhone | null {
    const kept = this.#v.notices
    if (!kept || !this.pinFor(kept.deviceId)?.grants.includes('agents_read')) return null
    return noticePhone({...kept})
  }
  /** A phone says where it takes notifications, in every session, so nothing is written unless it changed. Null takes back its own word. */
  async setNoticePhone(id: string, where: NoticePhone | null) {
    const kept = this.#v.notices, isIts = kept?.deviceId === uuid(id)
    if (where ? isIts && isDeepStrictEqual(noticePhone({...kept}), where) : !isIts) return
    await this.#edit(v => {
      if (where) { check(this.pinFor(id)); v.notices = {deviceId: id, ...noticePhone({...where})} }
      else if (v.notices?.deviceId === id) delete v.notices
    })
  }
  /** Apple does not know this name of a phone any more. A newer name stays. */
  async dropNoticePhone(token: string) {
    if (this.#v.notices?.token === token) await this.#edit(v => { if (v.notices?.token === token) delete v.notices })
  }
  acknowledgeRevoke(id: string) { return this.#edit(v => { v.pending = v.pending.filter(value => value !== id) }) }

  async registerHost({ deviceName, apiBaseUrl = DEFAULT_REMOTE_ORIGIN, accountBearer, challengeToken }: RegisterHostOptions, current: () => boolean = () => true, allowLoopback = false) {
    check(!this.#registering && !this.registration && !this.isDisabled() && current() && typeof deviceName === 'string' && deviceName.trim() && deviceName.length <= 120)
    const origin = apiOrigin(apiBaseUrl), valid = (s: unknown) => typeof s === 'string' && s.length > 0 && s.length <= 4096 && !/[\s\x00-\x1f]/.test(s)
    check(allowLoopback || origin.startsWith('https:'))
    check((valid(accountBearer) && challengeToken === undefined) || (valid(challengeToken) && accountBearer === undefined))
    this.#registering = true
    const post = async (path: string, data: object, token?: string) => {
      check(current() && !this.isDisabled()); const response = await fetch(origin + path, {method:'POST', redirect:'error', cache:'no-store', signal: AbortSignal.timeout(10_000), headers:{'Content-Type':'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {})}, body:JSON.stringify(data)})
      if (!response.ok) throw Error('Remote registration refused')
      const body: unknown = await response.json(); check(isObject(body)); return body
    }
    try {
      if (challengeToken) { const reply = await post('/api/v1/auth/verify', {token:challengeToken}); check(typeof reply.session_token === 'string' && valid(reply.session_token)); accountBearer = reply.session_token }
      const device = await post('/api/v1/devices/hosts', {name:deviceName.trim(), platform:'macos', identity_ed25519_pub:this.publicKeys.ed25519, exchange_x25519_pub:this.publicKeys.x25519}, accountBearer)
      check(device.kind === 'host' && device.trust_state === 'active' && device.identity_ed25519_pub === this.publicKeys.ed25519 && device.exchange_x25519_pub === this.publicKeys.x25519)
      const registration = {hostDeviceId:uuid(device.id), apiBaseUrl:origin}
      await this.#edit(v => { check(!v.disabled && !v.registration); v.registration = registration }, () => current() && !this.isDisabled()); return registration
    } finally { accountBearer = undefined; challengeToken = undefined; this.#registering = false }
  }
}
