import { createHash } from 'node:crypto'

/** A local diagnostic key, not an error payload. Hashes are not a confidentiality boundary. */
export function localErrorGroup(error: unknown, version: string | null) {
  const release = version ?? 'unknown'
  const name = error instanceof Error ? error.name : typeof error
  const message = error instanceof Error ? error.message : String(error)
  const group = createHash('sha256').update(JSON.stringify([release, name, message])).digest('hex')
  return { release, group }
}
