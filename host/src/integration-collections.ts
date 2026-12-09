import type { OperatorCollection, OperatorCollectionQuery } from './integration-contract.ts'

const object = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype
const exact = (value: Record<string, unknown>, allowed: readonly string[]) => Object.keys(value).every(key => allowed.includes(key))
const stringMatches = (value: unknown, pattern: RegExp): value is string => typeof value === 'string' && pattern.test(value)
const integrationId = /^[a-z][a-z0-9-]{0,31}$/
const collectionName = /^[a-z][a-z0-9-]*(?:\.[a-z0-9][a-z0-9-]*){0,4}$/
export function qualifiedCollection(id: string, collection: unknown): collection is string {
  return integrationId.test(id) && typeof collection === 'string' && collection.length <= 128 && collection.startsWith(`${id}.`) && collectionName.test(collection.slice(id.length + 1))
}

export function collectionQuery(value: unknown): value is OperatorCollectionQuery {
  if (!object(value)) return false
  if (value.op === 'list') return exact(value, ['op', 'project', 'order'])
    && (!Object.hasOwn(value, 'project') || stringMatches(value.project, /^[A-Za-z0-9_.-]{1,200}$/))
    && (!Object.hasOwn(value, 'order') || value.order === 'newest' || value.order === 'oldest')
  return value.op === 'show' && exact(value, ['op', 'repo', 'number', 'head'])
    && stringMatches(value.repo, /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/)
    && typeof value.number === 'number' && Number.isSafeInteger(value.number) && value.number > 0
    && (!Object.hasOwn(value, 'head') || stringMatches(value.head, /^(?:[a-fA-F0-9]{40}|[a-fA-F0-9]{64})$/))
}

interface CollectionRequest {
  v: 1
  integration: string
  collection: string
  query: OperatorCollectionQuery
}
export function collectionRequest(value: unknown): value is CollectionRequest {
  return object(value) && exact(value, ['v', 'integration', 'collection', 'query']) && value.v === 1
    && typeof value.integration === 'string' && qualifiedCollection(value.integration, value.collection) && collectionQuery(value.query)
}

/** Capture only own named readers, never handlers, tools or external parts. */
export function operatorCollections(id: string, given: unknown): Map<string, OperatorCollection['read']> {
  const readers = new Map<string, OperatorCollection['read']>()
  if (given === undefined) return readers
  if (!object(given)) throw Error('Invalid operator collections')
  for (const [name, reader] of Object.entries(given)) {
    if (!qualifiedCollection(id, name) || !object(reader) || !exact(reader, ['read']) || typeof reader.read !== 'function') throw Error('Invalid operator collection declaration')
    readers.set(name, reader.read.bind(reader))
  }
  return readers
}

export type CollectionReadCode = 'invalid' | 'forbidden' | 'unauthorized' | 'stale' | 'unavailable' | 'not-found'
export type CollectionReadResult = { ok: true; data: object } | { ok: false; error: { code: CollectionReadCode } }
export const collectionFailure = (code: CollectionReadCode) => ({ ok: false as const, error: { code } })

/** Providers own exact field projection. The bridge additionally admits only bounded plain JSON, with no secret/config keys or credential-bearing URLs. */
export function collectionData(raw: unknown): object {
  let budget = 240_000
  const walk = (value: unknown, depth: number): unknown => {
    if ((budget -= 8) < 0 || depth > 12) throw Error('Invalid projection')
    if (typeof value === 'string') {
      budget -= Buffer.byteLength(value)
      if (budget < 0 || value.length > 16_384 || /https?:\/\/[^\s/]+@/i.test(value) || /\b(?:gh[opusr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,}|Bearer [A-Za-z0-9._~-]{12,})\b/i.test(value)) throw Error('Invalid projection')
      return value
    }
    if (value === null || typeof value === 'boolean' || typeof value === 'number' && Number.isFinite(value)) return value
    if (Array.isArray(value)) {
      if (value.length > 2000) throw Error('Invalid projection')
      return Array.from(value, child => walk(child, depth + 1))
    }
    if (!object(value)) throw Error('Invalid projection')
    const result: Record<string, unknown> = Object.create(null)
    for (const [key, child] of Object.entries(value)) {
      budget -= Buffer.byteLength(key)
      if (!/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/.test(key) || /(?:token|password|credential|secret|configuration|^config$|authorization|^constructor$)/i.test(key)) throw Error('Invalid projection')
      result[key] = walk(child, depth + 1)
    }
    return result
  }
  if (!object(raw)) throw Error('Invalid projection')
  const projected = walk(raw, 0) as object
  if (Buffer.byteLength(JSON.stringify(projected)) > 256_000) throw Error('Invalid projection')
  return projected
}
