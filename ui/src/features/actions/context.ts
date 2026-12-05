import { timeOf, waited } from '../reports/time.ts'

/** Explicit metadata supplied with the decision, never inferred from its prose. */
export interface WorkContext {
  project: string
  branch?: string
  pullRequest?: { number: number; title?: string; url?: string }
}

const record = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
const text = (value: unknown) => typeof value === 'string' ? value.trim() : ''

export function itemContext(value: unknown, legacyProject?: unknown, links: readonly { url: string }[] = []): { project: string | null; change: { label: string; url?: string } | null } | null {
  const context = record(value)
  const project = text(context?.project) || text(legacyProject) || null
  const pr = record(context?.pullRequest)
  if (typeof pr?.number === 'number' && Number.isSafeInteger(pr.number) && pr.number > 0) {
    const title = text(pr.title)
    const url = text(pr.url)
    return { project, change: { label: `PR #${pr.number}${title ? ` · ${title}` : ''}`, ...(/^https?:\/\//i.test(url) ? { url } : {}) } }
  }
  // Older cards may link directly to a PR. Only one distinct, unambiguous URL identifies the change.
  const prs = new Map<string, string>()
  for (const link of links) {
    const match = /^(https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/([1-9]\d*))\/?$/i.exec(link.url)
    if (match) prs.set(link.url, `PR #${match[2]}`)
  }
  if (prs.size === 1) {
    const [url, label] = prs.entries().next().value!
    return { project, change: { label, url } }
  }
  const branch = text(context?.branch)
  return project || branch ? { project, change: branch ? { label: `Branch: ${branch}` } : null } : null
}

const localDateTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })

export function creationTime(value: string | null, now: number) {
  const at = timeOf(value)
  if (at === null) return null
  return { dateTime: new Date(at).toISOString(), local: localDateTime.format(at), age: waited(at, now) }
}
