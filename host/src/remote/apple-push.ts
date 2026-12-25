import { execFile } from 'node:child_process'
import { createHmac, createPrivateKey, sign, type KeyObject } from 'node:crypto'
import { connect } from 'node:http2'
import { sealNotice, type Notice, type NoticePhone } from '#shared/remote/notices.ts'

/**
 * One message to the user's iPhone through Apple's push service (`_specs/104-phone-notifications`). Apple gets a fixed
 * text and the words sealed for the phone, under a name for the agent that only this Mac and the phone could make.
 */

/** The iPhone app's own name, which the key was made for. */
const APP = 'dev.hobkin.remote'
const ORIGINS: Record<NoticePhone['environment'], string> = { sandbox: 'https://api.sandbox.push.apple.com', production: 'https://api.push.apple.com' }
/** Apple refuses a token older than an hour, and one made more often than every twenty minutes. */
const TOKEN_MS = 40 * 60_000
const WAIT_MS = 6_000
/** How long a message is worth telling. Apple drops it then as well. */
export const NOTICE_KEPT_MS = 12 * 3_600_000

export interface AppleKey { team: string; id: string; key: KeyObject }

/** The developer's key as the keychain keeps it: `<team>.<key id>.<base64>`. */
export function appleKey(line: string): AppleKey {
  const [, team, id, der] = /^([A-Z0-9]{10})\.([A-Z0-9]{10})\.([A-Za-z0-9+/]+=*)$/.exec(line.trim()) ?? []
  if (!team || !id || !der) throw Error('Not an Apple key')
  return { team, id, key: createPrivateKey({ key: Buffer.from(der, 'base64'), format: 'der', type: 'pkcs8' }) }
}

/** The key from the user's login keychain, or null without one. */
export function readAppleKey(): Promise<AppleKey | null> {
  if (process.platform !== 'darwin') return Promise.resolve(null)
  return new Promise((resolve) => {
    execFile('/usr/bin/security', ['find-generic-password', '-s', 'dev.hobkin.apple-push', '-w'], { timeout: 5_000 }, (error, line) => {
      try {
        resolve(error ? null : appleKey(line))
      } catch {
        resolve(null)
      }
    })
  })
}

export interface PushAnswer {
  /** Apple has it, the phone is gone, Apple does not want it, or it can go later. */
  outcome: 'taken' | 'gone' | 'refused' | 'later'
  /** Apple's own word for it, or why there was no answer. */
  reason: string
}

const GONE = new Set(['BadDeviceToken', 'DeviceTokenNotForTopic', 'Unregistered', 'ExpiredToken'])

export class ApplePush {
  readonly #key: AppleKey
  readonly #origins: Record<NoticePhone['environment'], string>
  readonly #now: () => number
  readonly #waitMs: number
  #token: { text: string; at: number } | null = null

  constructor({ key, origins = ORIGINS, now = Date.now, waitMs = WAIT_MS }: { key: AppleKey; origins?: Record<NoticePhone['environment'], string>; now?: () => number; waitMs?: number }) {
    this.#key = key
    this.#origins = origins
    this.#now = now
    this.#waitMs = waitMs
  }

  async send(phone: NoticePhone, notice: Notice): Promise<PushAnswer> {
    const answer = await this.#request(phone, notice)
    if (answer.reason !== 'ExpiredProviderToken') return answer
    this.#token = null
    return this.#request(phone, notice)
  }

  #bearer(): string {
    const now = this.#now()
    if (!this.#token || now - this.#token.at > TOKEN_MS) {
      const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url')
      const text = `${part({ alg: 'ES256', kid: this.#key.id })}.${part({ iss: this.#key.team, iat: Math.floor(now / 1000) })}`
      this.#token = { text: `${text}.${sign('sha256', Buffer.from(text), { key: this.#key.key, dsaEncoding: 'ieee-p1363' }).toString('base64url')}`, at: now }
    }
    return this.#token.text
  }

  /** On a connection of its own: a few messages an hour do not keep one busy. Never rejects. */
  #request(phone: NoticePhone, notice: Notice): Promise<PushAnswer> {
    return new Promise((resolve) => {
      const session = connect(this.#origins[phone.environment])
      const end = (answer: PushAnswer) => {
        clearTimeout(timer)
        session.destroy()
        resolve(answer)
      }
      const later = (error: Error) => end({ outcome: 'later', reason: error.message })
      const timer = setTimeout(() => later(Error('No answer')), this.#waitMs)
      session.on('error', later)
      const request = session.request({
        ':method': 'POST',
        ':path': `/3/device/${phone.token}`,
        authorization: `bearer ${this.#bearer()}`,
        'apns-topic': APP,
        'apns-push-type': 'alert',
        'apns-priority': '10',
        'apns-expiration': String(Math.floor((notice.at + NOTICE_KEPT_MS) / 1000)),
        // A newer message of the same agent takes the place of the older one on the phone.
        'apns-collapse-id': createHmac('sha256', Buffer.from(phone.key, 'hex')).update(notice.agent).digest('base64url').slice(0, 32),
      })
      let status = 0, body = ''
      request.setEncoding('utf8')
      request.on('response', (headers) => { status = Number(headers[':status']) })
      request.on('data', (chunk: string) => { if (body.length < 1_024) body += chunk })
      request.on('error', later)
      request.on('end', () => {
        const reason = /"reason"\s*:\s*"(\w+)"/.exec(body)?.[1] ?? String(status)
        end({ outcome: status === 200 ? 'taken' : status === 410 || GONE.has(reason) ? 'gone' : !status || status === 429 || status >= 500 ? 'later' : 'refused', reason })
      })
      request.end(JSON.stringify({
        aps: { alert: { title: 'Hobkin', body: 'An agent needs you.' }, sound: 'default', 'mutable-content': 1 },
        sealed: sealNotice(phone.key, notice),
      }))
    })
  }
}
