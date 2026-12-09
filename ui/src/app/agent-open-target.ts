import { hobkinAgentId, isHobkinTurn } from '#shared/protocol/hobkins.ts'
import type { WireSnapshot } from '#shared/protocol/snapshot.ts'

type Inventory = Pick<WireSnapshot, 'connection' | 'runs' | 'hobkins'>
type Destination = { screen: 'mind'; id?: never } | { screen: 'agent'; id: string }
const identifier = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/

/** Resolve only live identities, not names, retained runs, or an agent's current turn. */
export function resolveAgentOpenTarget(snapshot: Inventory, handle: string): Destination | undefined {
  if (snapshot.connection !== 'connected' || !Array.isArray(snapshot.runs) || !Array.isArray(snapshot.hobkins)) return
  if (handle === 'main:main') return { screen: 'mind' }
  const durable = snapshot.hobkins.filter(row => identifier.test(row.id))
  const jobs = snapshot.runs.filter(row => typeof row.id === 'string' && identifier.test(row.id) && row.kind !== 'main' && !isHobkinTurn(row) && ['running', 'waiting'].includes(row.state))
  const qualified = /^(durable|job):(.+)$/.exec(handle)
  if (qualified && !identifier.test(qualified[2]!)) return
  if (handle.startsWith('main:')) return
  const matches = qualified
    ? qualified[1] === 'durable' ? durable.filter(row => row.id === qualified[2]).map(row => hobkinAgentId(row.id)) : jobs.filter(row => row.id === qualified[2]).map(row => row.id!)
    : [...durable.filter(row => hobkinAgentId(row.id) === handle || row.id === handle).map(row => hobkinAgentId(row.id)), ...jobs.filter(row => row.id === handle).map(row => row.id!)]
  if (matches.length !== 1) return
  const id = matches[0]!
  // A malformed cross-kind collision in the internal page namespace cannot be opened safely.
  if (durable.filter(row => hobkinAgentId(row.id) === id).length + jobs.filter(row => row.id === id).length !== 1) return
  // The old unqualified route accepted only page IDs, not a durable's bare ID.
  if (!qualified && id !== handle) return
  return { screen: 'agent', id }
}
