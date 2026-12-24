import type { Entry, Room } from './contract.ts'

/** The audit log is lossless. The conversation contains only words addressed to the room. */
export function discussion(room: Room): Entry[] {
  const openings = new Map(room.members.map(m => [m.id, m.opening]))
  const spoken: Entry[] = []
  for (const e of room.entries) {
    if (e.kind === 'join' && room.deadline !== undefined) {
      const text = openings.get(e.by)
      if (text) spoken.push({ ...e, kind: 'opening', text })
    } else if (['say', 'propose', 'done', 'guide', 'decline', 'observation', 'raise', 'review'].includes(e.kind)) {
      spoken.push(e)
    }
  }
  return spoken
}
