import { createCipheriv, randomBytes } from 'node:crypto'
import { check } from './canonical.ts'

/**
 * An agent's message to the user's iPhone, as the Mac and the phone agree on it: how a phone says where it takes them,
 * and the sealed part Apple carries without being able to read it (`_specs/104-phone-notifications`).
 */

/** In `voice_grant`'s `features` from a host that can send them. */
export const NOTICES_FEATURE = 'notices-1'
/** Every sealed text has this many bytes, so its length tells Apple nothing. The longest message fits. */
const NOTICE_BYTES = 1_536
const SEALED_FOR = Buffer.from('hobkin-notice-v1')

/** Where a phone takes messages: Apple's name for the app on that phone, which of its servers knows it, and the phone's key. */
export interface NoticePhone {
  token: string
  environment: 'sandbox' | 'production'
  key: string
}

/** A `notice_register` or `notice_stop`, or anything else that should hold a phone's own words about itself. */
export function noticePhone(value: Record<string, unknown>): NoticePhone {
  const { token, environment, key } = value
  // Apple names no length for its tokens. They have 32 bytes today.
  check(typeof token === 'string' && /^(?:[0-9a-f]{2}){32,100}$/.test(token))
  check(environment === 'sandbox' || environment === 'production')
  check(typeof key === 'string' && /^[0-9a-f]{64}$/.test(key))
  return { token, environment, key }
}

export interface Notice {
  /** Whose conversation a tap opens. */
  agent: string
  title: string
  text: string
  /** Milliseconds since the epoch. */
  at: number
}

/** AES-256-GCM as CryptoKit joins it: the nonce, the sealed text, then the tag. */
export function sealNotice(key: string, { agent, title, text, at }: Notice): string {
  const plain = Buffer.alloc(NOTICE_BYTES, ' ')
  const words = Buffer.from(JSON.stringify({ v: 1, agent, title, text, at }))
  check(words.length <= NOTICE_BYTES)
  words.copy(plain)
  const nonce = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', Buffer.from(key, 'hex'), nonce)
  cipher.setAAD(SEALED_FOR)
  return Buffer.concat([nonce, cipher.update(plain), cipher.final(), cipher.getAuthTag()]).toString('base64')
}
