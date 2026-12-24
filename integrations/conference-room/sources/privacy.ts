/** What never reaches a room: files and fields left closed by their name, and details taken out of the text that is read. */

export const mark = '[withheld]'

// contactInfo, contact-info and CONTACT_INFO are the same words.
const words = (name: string) => name.replace(/([a-z\d])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z\d]+/).filter(Boolean).join(' ')

const secret = /(?:credential|secret|keychain|passwd|password|api[-_]?key|private[-_]?key|access[-_]?token|\.lock\b|auth\.json)/i
const code = /\.(?:[cm]?[jt]sx?|rs|go|py|swift|rb|[ch](?:pp)?|cs|tla|css|html|kt|java|gd|lua|sh)$/i
const memory = /^(?:(?:agents?|assistant|claude|personal|project|session|user|(?:long|short) term) )*(?:memory|memories)(?: (?:archive|bank|dump|export|files?|index|log|notes?|\d+))*$/
const contacts = /\b(?:contacts?|address ?books?|phone ?books?)\b/
const contactModule = /^(?:contacts?(?: (?:info|details|data|list))?|address ?book|phone ?book)$/

/** Words about secrets, wherever they stand. */
export const mentionsSecret = (text: string) => secret.test(text)

/** A path inside a project, or on another machine, that holds secrets, contacts, an agent's memory or something hidden.
 * Code about memory is still code: only notes and data are taken for what their name says. */
export function privatePath(path: string): boolean {
  const parts = path.split('/').filter(Boolean)
  if (parts.some(part => part.startsWith('.') || secret.test(part)) || /\.local\.[a-z\d]+$/i.test(path)) return true
  const names = parts.map((part, i) => words(i === parts.length - 1 ? part.replace(/\.[^.]+$/, '') : part))
  return code.test(path) ? contactModule.test(names.at(-1) ?? '') : names.some(name => memory.test(name) || contacts.test(name))
}

const field = /(?:^| )(?:e ?mails?|(?:tele)?phones?|fax|whatsapp|contacts?|passwords?|passwd|secrets?|credentials?|(?:api|private) ?keys?|(?:access|auth|refresh|api|session) ?tokens?|ssn|passport)(?: (?:address(?:es)?|numbers?|no|info|details?|names?|value))?$/

/** A column or a JSON key that names a contact or a secret. */
export const privateField = (name: string) => field.test(words(name)) || /^token$/i.test(name)

/** A table that is a list of contacts or secrets, or an agent's memory. */
export const privateTable = (name: string) => privateField(name) || memory.test(words(name)) || contacts.test(words(name))

type Detail = [found: RegExp, instead: string]
const label = '(?:password|passwd|secret|(?:api|private)[-_ ]?key|(?:access|auth|refresh|api|session)[-_ ]?token|client[-_ ]?secret)'
// Each stays quick on a line of a megabyte: a repeat either has an end or takes one word and never gives it back.
const details: Detail[] = [
  // sk- alone is also a province in the address of a posting, so what follows it has to look like a key.
  [/\bsk-(?:(?:proj|ant|or|svcacct|admin)-[\w-]{16,}|[A-Za-z\d]{20,})|\b[spr]k_(?:live|test)_[A-Za-z\d]{10,}/g, mark],
  [/\b(?:gh[oprsu]_|github_pat_|glpat-|xox[abeoprs]-)[\w-]{12,}|\b(?:AKIA|ASIA)[A-Z\d]{16}\b|\bAIza[\w-]{30,}|\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]*/g, mark],
  [/\b(bearer\s{1,4})(?=[\w.~+/-]{0,60}\d)[\w.~+/-]{12,}=*/gi, `$1${mark}`],
  [/(:\/\/)[^/\s@"'<>]{1,256}(?=@)/g, `$1${mark}`],
  [new RegExp(`\\b(${label}["']?\\s{0,4}[:=]\\s{0,4}["'\`]?)(?!\\[withheld)[^\\s"'\`,;)}\\]]{6,}`, 'gi'), `$1${mark}`],
  // An icon@2x.png and a package@16.0.1.patch have no one to write to.
  [/[\p{L}\d._%+-]{1,64}@(?!\dx\.|\d+\.\d)(?:[\p{L}\d-]{1,63}\.){1,8}\p{L}{2,24}(?![\p{L}\d])/gu, mark],
]
const phones: Detail[] = [
  // After the word, a date or a span of years is still not a number to call.
  [/\b((?:phone|telephone|tel|mobile|cell|whatsapp|fax)(?: number)?[^\w/+(]{0,6})(?!(?:19|20)\d\d ?[-–] ?(?:19|20)?\d\d(?!\d))\+?\(?\d[\d\s().-]{5,18}\d/gi, `$1${mark}`],
  [/(?<![\w+=/])\+(?=[\d(])(?:[\s().-]{0,3}\d){9,15}(?!\d)/g, mark],
  [/(?<![\w/=.-])(?:1[\s.-])?(?:\(\d{2,3}\)[\s.-]?\d{3,5}[\s.-]|\d{3}[.-]\d{3,4}[.-])\d{4}(?![\w-])/g, mark],
  // Between spaces only when it stands alone. In a longer row of numbers it is a drawing or a table.
  [/(?<![\w/=.-]|\d[\s,])(?:1\s)?\d{3}\s\d{3,4}[\s.-]\d{4}(?![\w-]|[\s,]\d)/g, mark],
]
const privateKey = /-----BEGIN [A-Z\d ]{0,40}PRIVATE KEY[A-Z\d ]{0,20}-----[^]*?(?:-----END [A-Z\d ]{0,60}-----|$)/g
const line = /[^\r\n]+/g
const link = /(https?:\/\/[^\s"'<>`\\[\],]+)/i

const without = (patterns: Detail[], text: string) => patterns.reduce((kept, [found, instead]) => kept.replace(found, instead), text)

/** Takes private keys, tokens, mail addresses and phone numbers out of a text and leaves everything around them. No line
 * moves, and the digits in a link stay: they are its address, not a phone number. */
export const withhold = (text: string) => text.replace(privateKey, key => key.replace(line, mark)).replace(line, words =>
  without(details, words).split(link).map((part, i) => i % 2 ? part : without(phones, part)).join(''))

type Reviver = (key: string, value: unknown, context?: { source: string }) => unknown
const { rawJSON } = JSON as unknown as { rawJSON(source: string): unknown }

/** The same for JSON, by its keys too. Numbers keep every digit, and links lose escapes that would hide them. */
export function withholdJson(source: string): string {
  const reviver: Reviver = (key, value, context) => {
    if (value === null || value === '' || typeof value === 'boolean') return value
    if (privateField(key)) return mark
    if (typeof value === 'string') return withhold(value)
    return typeof value === 'number' && context ? rawJSON(context.source) : value
  }
  const kept = JSON.stringify(JSON.parse(source, reviver))
  // A key is text as well. JSON that still shows a detail goes in as one plain string.
  const safe = withhold(kept)
  return safe === kept ? kept : JSON.stringify(safe)
}

export const withheldIn = (texts: string[]) => texts.reduce((count, text) => count + text.split(mark).length - 1, 0)
