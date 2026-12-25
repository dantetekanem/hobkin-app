import type { Entry, Room } from './contract.ts'

interface Line {
  key: string
  title: string
  at: number
  kind: 'step' | 'working' | 'reply'
  text: string
}

const status: Readonly<Record<string, string>> = {
  ack: 'Accepted the invitation', prepare: 'Prepared my notes', compact: 'Condensed my notes',
  ready: 'Ready to join', organize:'Organized the proposed subjects', agenda:'Reviewed the agenda', draft:'Submitted the decision brief', join: 'Joined the discussion', call: 'Called for a vote',
  vote: 'Cast a private ballot', withdraw: 'Withdrew my proposal', note: 'Added a notebook entry',
}
const shared: Readonly<Record<string, string>> = {
  stall: 'Discussion paused for guidance', expire: 'Time expired', cancel: 'Conference cancelled',
  guide: 'Received guidance', defer: 'Proposal deferred', extend: 'Conference extended',
}

/** Only version stamps leave in the global snapshot. The native window reads one agent's plain text separately. */
export class AgentActivity {
  private readonly lines = new Map<string, (Line & { room: string })[]>()
  private readonly positions = new Map<string, number>()
  private snapshot: { agentActivity: Record<string, string> } = { agentActivity: {} }

  state() { return this.snapshot }

  read(id: string) {
    return { id, items: this.lines.get(id)?.map(({ room: _room, ...line }) => line) ?? [] }
  }

  /** An older room can disappear without changing the newest entry. Invalidate
   * each affected feed so an open chat cannot keep the previous projection. */
  forget(room: Room) {
    this.positions.delete(room.id)
    const agentActivity = { ...this.snapshot.agentActivity }
    for (const { id } of room.members) {
      const items = this.lines.get(id)
      if (!items) continue
      const kept = items.filter(item => item.room !== room.id)
      if (items.length === kept.length) continue
      if (kept.length) {
        this.lines.set(id, kept)
        agentActivity[id] = crypto.randomUUID()
      } else {
        this.lines.delete(id)
        delete agentActivity[id]
      }
    }
    this.snapshot = { agentActivity }
  }

  /** Replay existing rooms once, then consume only new committed entries. Never turn an event into a chat prompt. */
  accept(room: Room) {
    const seen = this.positions.get(room.id) ?? 0
    if (seen >= room.revision) return false
    const updates: Record<string, string> = {}
    const members = new Map(room.members.map(m => [m.id, m]))
    const add = (id: string, e: Entry, text: string, kind: Line['kind'] = 'step', suffix = '') => {
      if (!members.has(id)) return
      const items = this.lines.get(id) ?? []
      if (items.at(-1)?.kind === 'working') items.pop()
      const key = e.id + suffix
      items.push({ room: room.id, key, title: room.title, at: e.at, text, kind })
      if (items.length > 256) items.shift()
      this.lines.set(id, items)
      updates[id] = key
    }
    const all = (e: Entry, text: string, suffix = '') => {
      for (const m of room.members) add(m.id, e, text, 'step', suffix)
    }
    for (const e of room.entries.slice(seen)) {
      if (e.kind === 'create') {
        for (const m of room.members) add(m.id, e, 'Invited as ' + m.role + ' · ' + m.agenda)
      } else if (room.tools) {
        // These agents speak in their own chats, where each call already shows. Add only what happens around them.
        if (e.kind === 'observation') all(e, e.text)
        else if (Object.hasOwn(shared, e.kind)) all(e, shared[e.kind])
      } else if (e.kind === 'log') {
        if (e.agent) {
          if (e.working !== undefined) add(e.agent, e, e.text, e.working ? 'working' : 'step')
        } else {
          // Older journals identify research by display name. Never attribute ambiguous names.
          const matches = room.members.filter(m => e.text.startsWith(m.name + ' researched: ') || e.text.startsWith(m.name + ' looked up “'))
          if (matches.length === 1) {
            const [who] = matches
            const files = e.text.startsWith(who.name + ' researched: ')
            add(who.id, e, files ? 'Researched: ' + e.text.slice(who.name.length + ' researched: '.length) : 'Looked up a public reference')
          }
        }
      } else if (e.kind === 'decline') {
        for (const m of room.members) {
          if (m.id === e.by) add(m.id, e, e.text, 'reply')
          else add(m.id, e, 'Preparation paused because an invitation was declined')
        }
      } else if (e.kind === 'guide' && (room.deadline === undefined || room.entries.findIndex(item => item.kind === 'join') > room.entries.indexOf(e))) {
        // During preparation a clarification does not cancel the work already in progress.
        continue
      } else if (Object.hasOwn(shared, e.kind)) all(e, shared[e.kind])
      else if (Object.hasOwn(status, e.kind)) add(e.by, e, status[e.kind])
      else if (['say', 'propose', 'done', 'observation', 'raise', 'review'].includes(e.kind)) add(e.by, e, e.text, 'reply')
      // A draft is released at the last join, not its earlier authoring time or the end of the replay.
      if (e.kind === 'join' && !room.tools && room.deadline !== undefined && e === room.entries.findLast(item => item.kind === 'join')) {
        for (const m of room.members) if (m.opening) add(m.id, e, m.opening, 'reply', ':opening')
      }
    }
    if (room.status === 'completed') all(room.entries[room.entries.length - 1], 'Conference complete', ':end')
    this.positions.set(room.id, room.revision)
    if (!Object.keys(updates).length) return false
    this.snapshot = { agentActivity: { ...this.snapshot.agentActivity, ...updates } }
    return true
  }
}
