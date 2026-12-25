import { Database } from 'bun:sqlite'
import type { CreateRoom, DeleteRoom, Note, OwnerAction, Room, RoomHeader, Seat, SeatAction, SystemAction } from './contract.ts'
import { agentAction, due, invite, ownerAction, redact, systemAction } from './journal-domain.ts'

/** Each committed revision stores the action and the resulting owner snapshot atomically.
 * Only view() is safe for a seat. Coordinator-only actions must be authenticated by the host. */
export class Journal {
  readonly #db: Database
  readonly #now: () => number

  constructor(sqlitePath: string, now: () => number = Date.now) {
    this.#now = now
    this.#db = new Database(sqlitePath, { create: true, strict: true })
    this.#db.exec(`
      PRAGMA busy_timeout = 5000;
      PRAGMA foreign_keys = ON;
      PRAGMA secure_delete = ON;
      CREATE TABLE IF NOT EXISTS rooms (
        id TEXT PRIMARY KEY,
        state TEXT NOT NULL,
        project TEXT AS (state ->> 'project'),
        createdAt INTEGER AS (state ->> 'createdAt'),
        status TEXT AS (state ->> 'status'),
        deadline INTEGER AS (state ->> 'deadline')
      );
      CREATE INDEX IF NOT EXISTS history ON rooms(project, createdAt);
      CREATE INDEX IF NOT EXISTS deadlines ON rooms(status, deadline);
      CREATE TABLE IF NOT EXISTS actions (
        room TEXT NOT NULL REFERENCES rooms(id), revision INTEGER NOT NULL,
        entry TEXT NOT NULL UNIQUE, at INTEGER NOT NULL, actor TEXT NOT NULL,
        kind TEXT NOT NULL, payload TEXT NOT NULL, report TEXT,
        PRIMARY KEY(room, revision)
      );
      CREATE INDEX IF NOT EXISTS by_actor ON actions(actor, kind, at);
    `)
  }

  #save(room: Room, action: SeatAction | OwnerAction | SystemAction | CreateRoom) {
    const entry = room.entries.at(-1)
    if (!entry || room.entries.length !== room.revision + 1) throw new Error('Missing journal entry')
    room.revision++
    if (room.revision === 1) {
      this.#db.query('INSERT INTO rooms (id, state) VALUES (?, ?)').run(room.id, JSON.stringify(room))
    } else {
      this.#db.query('UPDATE rooms SET state = ? WHERE id = ?').run(JSON.stringify(room), room.id)
    }
    // Preserve the report at the point of expiry even when the owner later resumes.
    this.#db.query('INSERT INTO actions (room, revision, entry, at, actor, kind, payload, report) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(room.id, room.revision, entry.id, entry.at, entry.by, entry.kind, JSON.stringify(action), room.report ?? null)
    return room
  }

  #load(id: string, now: number) {
    const room = this.snapshot(id)
    if (!room) throw new Error('Unknown conference')
    if (room.id !== id || room.revision !== room.entries.length) throw new Error('Invalid journal snapshot')
    if (due(room, now)) this.#expire(room, now)
    return room
  }

  #expire(room: Room, now: number) {
    const action = { type: 'expire' } as const
    systemAction(room, action, now)
    this.#save(room, action)
  }

  create(input: CreateRoom, seats: Seat[]): Room {
    return this.#db.transaction(() => {
      // Copy only a room's original notes, never its inherited history.
      const notebook = !input.project || input.isolated ? [] : this.#db.query<Note, [string]>(`
        SELECT n.value ->> 'id' AS id, n.value ->> 'by' AS "by", n.value ->> 'label' AS label,
          n.value ->> 'text' AS text, n.value ->> 'source' AS source, r.id AS room
        FROM rooms r, json_each(r.state, '$.notebook') n
        WHERE r.project = ? AND coalesce(r.state ->> 'isolated', 0) = 0 AND n.value ->> 'room' = r.id
        ORDER BY r.createdAt, r.rowid, n.key`).all(input.project)
      return this.#save(invite(input, seats, this.#now(), notebook), input)
    }).immediate()
  }

  /** One ordered cursor at startup, not a separate read for each window, member or event. */
  replay(visit: (room: Room) => void) {
    for (const row of this.#db.query<{ state: string }, []>('SELECT state FROM rooms ORDER BY createdAt, rowid').iterate()) {
      visit(JSON.parse(row.state) as Room)
    }
  }

  /** A read-only projection must never advance the room's deadline or append a journal entry. */
  snapshot(id: string): Room | undefined {
    const row = this.#db.query<{ state: string }, [string]>('SELECT state FROM rooms WHERE id = ?').get(id)
    return row ? JSON.parse(row.state) as Room : undefined
  }

  get(id: string): Room {
    return this.#db.transaction(() => this.#load(id, this.#now())).immediate()
  }

  list(): RoomHeader[] {
    return this.#db.transaction(() => {
      const now = this.#now()
      const overdue = this.#db.query<{ id: string }, [number]>(`
        SELECT id FROM rooms WHERE status IN ('live', 'stalled') AND deadline <= ?`).all(now)
      for (const { id } of overdue) this.#load(id, now)
      return this.#db.query<RoomHeader, []>(`
        SELECT id, state ->> 'title' AS title, project, status, createdAt, state ->> 'goal' AS goal, state ->> 'revision' AS revision
        FROM rooms ORDER BY createdAt DESC, rowid DESC`).all()
    }).immediate()
  }

  /** Delete only the archive the owner confirmed. No new entry, replay or agent turn. */
  remove({ room: id, revision, confirm }: DeleteRoom): Room {
    if (confirm !== true) throw Error('Confirm deletion of this conference.')
    return this.#db.transaction(() => {
      const room = this.#load(id, this.#now())
      if (room.status !== 'completed' && room.status !== 'cancelled') throw Error('Finish or stop this conference before deleting it.')
      if (room.revision !== revision) throw Error('This conference changed. Reopen it before deleting.')
      // Later same-project rooms can contain copies, identified by their original room,
      // not by text. Preserve their authored notes, transcript, actions and decisions.
      if (room.project && room.notebook.some(note => note.room === id)) {
        this.#db.query(`
          UPDATE rooms SET state = json_set(state, '$.notebook', json((
            SELECT json_group_array(json(n.value) ORDER BY n.key)
            FROM json_each(rooms.state, '$.notebook') n WHERE n.value ->> 'room' IS NOT ?1
          )))
          WHERE project = ?2 AND id <> ?1 AND EXISTS (
            SELECT 1 FROM json_each(rooms.state, '$.notebook') n WHERE n.value ->> 'room' = ?1
          )`).run(id, room.project)
      }
      this.#db.query('DELETE FROM actions WHERE room = ?').run(id)
      if (this.#db.query('DELETE FROM rooms WHERE id = ?').run(id).changes !== 1) throw Error('Unable to delete this conference.')
      return room
    }).immediate()
  }

  #change(id: string, action: SeatAction | OwnerAction | SystemAction, apply: (room: Room, now: number) => void) {
    // Acquire the write lock before reading, including when another coordinator has the file open.
    const result = this.#db.transaction(() => {
      const now = this.#now()
      const room = this.#load(id, now)
      // A rejected action discards its in-memory edits, but must not roll back an
      // independently due expiry detected by #load. SQLite failures still abort.
      try { apply(room, now) } catch (error) {
        if (error instanceof Error) return error
        throw error
      }
      this.#save(room, action)
      if (due(room, now)) this.#expire(room, now) // owner shortened a running conference
      return room
    }).immediate()
    if (result instanceof Error) throw result
    return result
  }

  agent(id: string, by: string, action: SeatAction): Room {
    return this.#change(id, action, (room, now) => agentAction(room, by, action, now))
  }

  owner(id: string, action: OwnerAction): Room {
    return this.#change(id, action, (room, now) => ownerAction(room, action, now))
  }

  system(id: string, action: SystemAction): Room {
    if (action.type === 'expire') {
      const room = this.get(id)
      if (room.status !== 'expired') throw new Error('Deadline not reached')
      return room
    }
    return this.#change(id, action, (room, now) => systemAction(room, action, now))
  }

  view(id: string, by: string): Room { return redact(this.get(id), by) }
  close(): void { this.#db.close() }
}
