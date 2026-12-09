import { hobkinAgentId, HOBKIN_ID } from '#shared/protocol/hobkins.ts'
import type { HostState } from '@/lib/host/state.ts'
import { isLive } from '@/lib/host/state.ts'
import type { UpdateSourceState } from '#shared/protocol/ui-drive-update.ts'

/** The snapshot is attestation only while this seat is independently live, never after retaining an offline view. */
export function sourceUpdaterIdentity(host: HostState, id?: string) {
  const proof = host.snapshot.sourceUpdater
  if (!isLive(host) || !host.snapshotReady || host.snapshot.connection !== 'connected' || !host.home || !proof ||
    proof.home !== host.home || !proof.epoch || !HOBKIN_ID.test(proof.id) || !Number.isFinite(Date.parse(proof.createdAt)) ||
    (id !== undefined && proof.id !== id)) return null
  const rows = host.snapshot.hobkins?.filter(row => row.id === proof.id)
  const row = rows?.length === 1 ? rows[0] : undefined
  if (!row || row.createdAt !== proof.createdAt || (row.state !== 'working' && row.state !== 'waiting')) return null
  return { proof, row, seatEpoch: host.epoch }
}

type Identity = NonNullable<ReturnType<typeof sourceUpdaterIdentity>>
function same(first: Identity, last: Identity | null): boolean {
  return !!last && first.seatEpoch === last.seatEpoch && first.proof.home === last.proof.home &&
    first.proof.epoch === last.proof.epoch && first.proof.id === last.proof.id && first.proof.createdAt === last.proof.createdAt
}

export function createSourceUpdaterAccess(deps: {
  host: () => HostState
  navigate: (agent: string) => void
  painted: () => Promise<void>
  rendered: (agent: string, createdAt: string, epoch: string) => boolean
}) {
  const read = (id?: string): UpdateSourceState['updaterAgent'] => {
    const current = sourceUpdaterIdentity(deps.host(), id)
    if (!current) return { id: null, state: 'unknown', run: null }
    const row = current.row
    return { id: row.id, state: row.state, run: row.run }
  }
  return {
    read,
    open: async (id: string) => {
      const first = sourceUpdaterIdentity(deps.host(), id)
      if (!first) return false
      const agent = hobkinAgentId(first.row.id)
      deps.navigate(agent)
      await deps.painted()
      const last = sourceUpdaterIdentity(deps.host(), id)
      return same(first, last) && deps.rendered(agent, first.proof.createdAt, first.proof.epoch)
    },
  }
}
