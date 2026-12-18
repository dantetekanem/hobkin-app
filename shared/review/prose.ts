const CONTROL_OR_BIDI = /[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁠-⁩﻿]+/g
const HAS_CONTROL_OR_BIDI = /[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁠-⁩﻿]/
const BAD_WHITESPACE = /(?:^\s|\s$|[^\S ]| {2})/

/**
 * Model prose is display text. Control and bidirectional formatting characters go, whitespace collapses
 * and the length is capped. Ported from pi-coder's `noteText`.
 */
export function cleanProse(value: unknown, limit: number): string {
  if (typeof value !== 'string') return ''
  const text = value
    .replace(CONTROL_OR_BIDI, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (text.length <= limit) return text
  const characters = Array.from(text)
  return characters.length <= limit ? text : `${characters.slice(0, limit - 1).join('').trimEnd()}…`
}

/** True when text is already clean and within its limit, as saved prose must be. */
export function isCleanProse(value: unknown, limit: number): value is string {
  if (typeof value !== 'string') return false
  if (!(limit >= 1)) return cleanProse(value, limit) === value
  if (HAS_CONTROL_OR_BIDI.test(value) || BAD_WHITESPACE.test(value)) return false
  return value.length <= limit || Array.from(value).length <= limit
}

/** A path inside the repository: relative, forward slashes, no `.` or `..` parts. */
export function isSafePath(path: unknown): path is string {
  return (
    typeof path === 'string' &&
    path.length > 0 &&
    !path.startsWith('/') &&
    !path.includes('\\') &&
    !/[\u0000-\u001f\u007f]/.test(path) &&
    path.split('/').every((part) => part.length > 0 && part !== '.' && part !== '..')
  )
}

/** "one file", "3 files". */
export function count(amount: number, singular: string, plural = `${singular}s`): string {
  return `${amount.toLocaleString('en-US')} ${amount === 1 ? singular : plural}`
}

/** "a", "a and b", "a, b and c". */
export function listed(items: readonly string[]): string {
  if (items.length <= 1) return items.join('')
  return `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`
}
