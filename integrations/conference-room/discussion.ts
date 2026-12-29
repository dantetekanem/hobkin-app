import type { Entry, Room } from './contract.ts'

const spoken = ['say', 'propose', 'done', 'guide', 'decline', 'observation', 'raise', 'review']
// Where agents use tools, the room also shows its agenda, floor prompts, notes and ballots as they come.
const live = [...spoken, 'agenda', 'require', 'note', 'floor', 'reopen', 'call', 'vote', 'close', 'report']

/** The audit log is lossless. The conversation contains only words addressed to the room. */
export function discussion(room: Room): Entry[] {
  const { tools } = room
  const openings = new Map(room.members.map(m => [m.id, m.opening]))
  return room.entries.flatMap((e): Entry[] => {
    if (e.kind !== 'join') return (tools ? live : spoken).includes(e.kind) ? [e] : []
    // The owner sees live openings. The journal seals peer reads until everyone has joined.
    const text = tools ? e.text : room.deadline === undefined ? undefined : openings.get(e.by)
    return text ? [{ ...e, kind: 'opening', text }] : []
  })
}
