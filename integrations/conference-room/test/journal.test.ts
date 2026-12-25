import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import type { CreateRoom, Seat, SeatAction, SystemAction } from '../contract.ts'
import { agentAction, ownerAction } from '../journal-domain.ts'
import { Journal } from '../journal.ts'

const seats: Seat[] = Array.from({ length: 11 }, (_, i) => ({
  id: `seat-${i}`, name: `Name ${i}`, model: 'test', engine: 'pi', effort: 'medium',
  percent: 50 + i, project: 'conference', role: `role ${i}`, agenda: `agenda ${i}`,
}))
function input(team: Seat[] = seats.slice(0, 3)): CreateRoom {
  return { title: 'Design', goal: 'Pick a plan', project: 'conference', minutes: 180, web: false,
    invites: team.map(({ id, role, agenda }) => ({ id, role, agenda })) }
}
const question = {question:'Which plan?',position:'Plan A',challenge:'Time?',change:'New costs',evidence:['study']}
const dossier = {findings:'study',concerns:[question]}
const cleanup: (() => void)[] = []
afterEach(() => { while (cleanup.length) cleanup.pop()?.() })
function setup(size = 3, path = ':memory:') {
  const clock = { now: 1_000 }
  const j = new Journal(path, () => clock.now)
  cleanup.push(() => j.close())
  const team = seats.slice(0, size)
  const { id } = j.create(input(team), team)
  const send = (i: number, action: SeatAction) => j.agent(id, team[i].id,
    action.type==='propose'?{topic:'T1',...action}:action)
  function prepare(i: number) {
    send(i, { type: 'ack' })
    send(i, { type: 'prepare', notes: `private-${i}` })
    if (team[i].percent > 50) send(i, { type: 'compact' })
    send(i, { type: 'ready', opening: `opening-${i}`, dossier })
  }
  function live() {
    team.forEach((_, i) => prepare(i))
    team.forEach((_, i) => send(i, { type: 'join' }))
    send(0,{type:'organize',groups:[{title:'Plan',owner:team[0].id,concerns:team.map((_,i)=>'C'+(i+1))}]})
    team.forEach((_,i)=>send(i,{type:'agenda',split:[],add:[]}))
    return j.get(id)
  }
  function review() {
    send(0,{type:'draft',summary:'Pick a plan', body:'## Choice\n\nKeep the current plan.'})
    team.forEach((_,i)=>send(i,{type:'review',text:'Checked',approved:true}))
  }
  const proposal = { type: 'propose', text: 'Plan A', rationale: 'Lower cost', evidence: ['study'] } as const
  const propose = () => send(0, { ...proposal, evidence: [...proposal.evidence] }).motions.at(-1)!
  function call(motion: string, challenger: string) {
    j.agent(id, challenger, { type: 'say', text: 'Objection', motion })
    j.agent(id,j.get(id).motions.find(m=>m.id===motion)!.author, { type: 'call', motion })
  }
  const vote = (i: number, motion: string, yes: boolean) => send(i, { type: 'vote', motion, yes, reason: `reason-${i}` })
  return { clock, j, team, id, send, prepare, live, propose, call, vote, review }
}

test('a next step must refer to an approved decision, not a failed vote or an arbitrary command', () => {
  const {live, send, propose, call, vote, review} = setup()
  live()
  const m = propose()
  call(m.id, m.challenger)
  for (let i = 0; i < 3; i++) vote(i, m.id, false)
  review()
  assert.throws(() => send(1, {type:'done', text:'Done', next:{decision:1, step:'Start anyway.'}}), /approved/)
  assert.equal(send(1, {type:'done', text:'No action', next:null}).done.length, 1)
})

test('unique durable ids, matching invites, 3–10 seats', () => {
  const { j, team } = setup()
  for (const invalid of [seats.slice(0, 2), seats, [seats[0], seats[1], seats[1]],
    [...team.slice(0, 2), { ...seats[2], id: 'user' }]]) {
    assert.throws(() => j.create(input(invalid), invalid))
  }
  assert.throws(() => j.create(input(), seats.slice(1, 4)))
  assert.throws(() => j.create({ ...input(), minutes: -1 }, team))
  assert.equal(j.create(input(seats.slice(0, 10)), seats.slice(0, 10)).members.length, 10)
  assert.equal(j.list().length, 2)
})

test('unrelated rooms without a folder never share a notebook or record prior chat folders', () => {
  const { j, team } = setup()
  const request = { ...input(), project: '' }
  const mixed = team.map((s,i) => ({ ...s, project: i ? '/other' : '' }))
  const first = j.create(request, mixed)
  assert.ok(first.members.every(s => s.project === ''))
  j.system(first.id, { type: 'verify', text: 'one room only', source: 'source' })
  assert.deepEqual(j.create(request, mixed).notebook, [])
})

test('preparation order, mandatory >50% compaction, independent opening, all joined barrier', () => {
  const { j, id, send, prepare, clock } = setup()
  assert.throws(() => j.view(id, 'outsider'))
  assert.throws(() => send(0, { type: 'prepare', notes: 'oops' }))
  prepare(0)
  send(1, { type: 'ack' })
  send(1, { type: 'prepare', notes: 'private-1' })
  assert.throws(() => send(1, { type: 'ready', opening: 'no compact' }))
  send(1, { type: 'compact' })
  send(1, { type: 'ready', opening: 'opening-1', dossier })
  assert.equal(j.get(id).members[0].notes, 'private-0')
  assert.doesNotMatch(JSON.stringify(j.view(id, seats[2].id)), /opening-0|private-0/)
  prepare(2)
  send(0, { type: 'join' }); send(1, { type: 'join' })
  assert.throws(() => send(0, { type: 'say', text: 'early' }))
  assert.equal(j.get(id).deadline, undefined)
  clock.now += 2_000_000
  const live = send(2, { type: 'join' })
  assert.equal(live.deadline, clock.now + 180 * 60_000)
  assert.equal(live.status, 'live')
  const view = j.view(id, seats[2].id)
  assert.equal(view.members[0].opening, 'opening-0')
  assert.doesNotMatch(JSON.stringify(view), /private-0/)
})

test('replies and challenge refer to existing entries and active motion; secret ballots until all four vote', () => {
  const { j, id, send, live, propose, call, vote } = setup(4)
  live()
  const first = send(0, { type: 'say', text: 'hello' }).entries.at(-1)!
  assert.throws(() => send(1, { type: 'say', text: 'no', replyTo: 'missing' }))
  assert.equal(send(1, { type: 'say', text: 'yes', replyTo: first.id }).entries.at(-1)!.replyTo, first.id)
  const { id: motion, challenger } = propose()
  assert.notEqual(challenger, seats[0].id)
  assert.throws(() => send(0, { type: 'call', motion }))
  assert.throws(() => send(1, { type: 'propose', text: 'another', evidence: [], rationale: 'alternative' }))
  assert.throws(() => vote(0, motion, true))
  call(motion, challenger)
  vote(0, motion, true)
  assert.throws(() => vote(0, motion, true))
  vote(1, motion, true); vote(2, motion, false)
  const view = j.view(id, seats[3].id)
  assert.equal(view.motions[0].votes.length, 0)
  assert.doesNotMatch(JSON.stringify(view), /reason-0|reason-1|reason-2/)
  assert.equal(j.get(id).motions[0].votes.length, 3)
  assert.equal(vote(3, motion, true).motions[0].status, 'approved')
  assert.equal(j.view(id, seats[0].id).motions[0].votes.length, 4)
  assert.throws(() => vote(2, motion, true))
})

test('rejected proposals require real revisions and explicit lineage; amend, combine, rotate and withdraw', () => {
  const { live, propose, call, vote, send } = setup()
  live()
  const first = propose()
  call(first.id, first.challenger)
  vote(0, first.id, true); vote(1, first.id, false)
  assert.equal(vote(2, first.id, false).motions[0].status, 'rejected')
  assert.throws(propose)
  const action = { type: 'propose', text: 'Plan A', rationale: 'Lower cost', evidence: ['study'], parents: [first.id] } as const
  assert.throws(() => send(0, { ...action, parents: [first.id], evidence: ['study'] }))
  const revision = send(0, { ...action, parents: [first.id], evidence: ['new data'] }).motions[1]
  assert.equal(revision.version, 2)
  assert.notEqual(first.challenger, revision.challenger)
  assert.throws(() => send(1, { type: 'withdraw', motion: revision.id }))
  assert.throws(() => send(1, { type: 'propose', text: 'new', parents: [revision.id], evidence: [], rationale: 'other' }))
  const amended = send(0, { type: 'propose', text: 'combined', parents: [first.id, revision.id], evidence: [], rationale: 'merged' })
  assert.equal(amended.motions[1].status, 'superseded')
  assert.equal(amended.motions[2].version, 3)
  assert.equal(send(0, { type: 'withdraw', motion: amended.motions[2].id }).motions[2].status, 'withdrawn')
})

test('an approval is final, even with fresh reasons; independent proposals restart at version one', () => {
  const { j, id, live, propose, call, vote, send } = setup()
  live()
  const first = propose()
  call(first.id, first.challenger)
  vote(0, first.id, true); vote(1, first.id, true)
  const approved = vote(2, first.id, false)
  const action = { type: 'propose' as const, text: 'Plan B', rationale: 'New constraint', evidence: [] }
  assert.throws(() => send(0, { ...action, parents: [first.id] }), /approved/i)
  assert.throws(() => send(1, { ...action, text: ' PLAN  A ' }))
  assert.deepEqual(j.get(id), approved)
  send(1,{type:'raise',concern:{...question,question:'Second plan?'}})
  const next = send(1, {...action,topic:'T2'})
  assert.deepEqual(next.motions[0], approved.motions[0])
  assert.equal(next.motions[1].version, 1)
  assert.deepEqual(next.motions[1].parents, [])
  assert.throws(() => send(1, { ...action, text: 'Merge', rationale: 'Combined', parents: [next.motions[1].id, first.id] }), /approved/i)
  assert.deepEqual(j.get(id), next)
  const report = j.owner(id, { type: 'cancel', confirm: true }).report ?? ''
  assert.match(report, /Proposal 1 .*Plan A/)
  assert.match(report, /Proposal 2 .*Plan B/)
})

test('legacy links to approvals are displayed as separate proposals without changing the archive', () => {
  const { live, propose, call, vote } = setup()
  live()
  const first = propose()
  call(first.id, first.challenger)
  vote(0, first.id, true); vote(1, first.id, true)
  const archived = vote(2, first.id, true)
  archived.motions.push({ ...first, id: 'legacy', parents: [first.id], version: 2, text: 'Plan B' })
  const before = structuredClone(archived.motions)
  ownerAction(archived, { type: 'cancel', confirm: true }, 2000)
  assert.match(archived.report ?? '', /Proposal 2 · open — Plan B/)
  assert.deepEqual(archived.motions, before)
})

test('replacing an open proposal is explicit, author-only and atomic, including failed validation', () => {
  const { j, id, live, propose, call, send, team } = setup()
  live()
  const first = propose()
  const before = j.get(id)
  const draft = structuredClone(before)
  const amend = { type: 'propose' as const, text: 'Plan B', rationale: 'New constraint', evidence: [], parents: [first.id] }
  assert.throws(() => send(0, { ...amend, parents: [] }))
  assert.throws(() => send(1, amend))
  assert.throws(() => agentAction(draft, team[0].id, { ...amend, rationale: first.rationale }, 2000))
  assert.deepEqual(draft, before)
  const after = send(0, amend)
  assert.equal(after.revision, before.revision + 1)
  assert.deepEqual(after.motions[0], { ...first, status: 'superseded' })
  const second = after.motions[1]
  assert.deepEqual(second.parents, [first.id])
  assert.equal(second.version, 2)
  assert.equal(second.status, 'open')
  assert.deepEqual(after.entries.slice(0, -1), before.entries)
  call(second.id, second.challenger)
  assert.throws(() => send(0, { ...amend, parents: [second.id], text: 'Plan C', rationale: 'Change again' }))
  assert.equal(j.get(id).motions[1].status, 'voting')
})

test('withdrawn ideas can be revised but cannot fork a lineage after approval', () => {
  const { j, id, live, propose, call, vote, send } = setup()
  live()
  const first = propose()
  send(0, { type: 'withdraw', motion: first.id })
  const action = { type: 'propose' as const, text: 'Lean plan', evidence: [], rationale: 'Meets deadline', parents: [first.id] }
  assert.throws(() => send(1, { ...action, rationale: first.rationale }))
  const revised = send(1, action).motions[1]
  assert.equal(revised.version, 2)
  call(revised.id, revised.challenger)
  for (let i = 0; i < 3; i++) vote(i, revised.id, true)
  assert.throws(() => send(0, { ...action, text: 'Alternate', rationale: 'Try again' }))
  const final = j.owner(id, { type: 'cancel', confirm: true })
  assert.deepEqual(final.motions.map(m => m.status), ['withdrawn', 'approved'])
  assert.match(final.report ?? '', /Proposal 1 · revision 2 .*Lean plan/)
})

test('system activity records validated agent attribution without leaking into seat views or reports', () => {
  const { j, id, team, live, send, propose, call, vote } = setup()
  live()
  const m = propose()
  call(m.id, m.challenger)
  vote(0, m.id, true)
  const log = { type: 'log' as const, text: 'sensitive lookup', agent: team[0].id }
  const activity = j.system(id, { ...log, working: true }).entries.at(-1)!
  assert.equal(activity.by, 'system')
  assert.equal(activity.agent, team[0].id)
  assert.equal(activity.working, true)
  const before = j.system(id, { ...log, working: false })
  assert.equal(j.get(id).entries.at(-1)?.working, false)
  for (const invalid of [{ agent: 'outsider' }, { agent: 0 }, { agent: null }, { working: 'false' }, { working: null }, { by: 'user' }]) {
    assert.throws(() => j.system(id, { ...log, ...invalid } as SystemAction))
  }
  assert.deepEqual(j.get(id), before)
  assert.throws(() => send(1, { type: 'say', text: 'reply', replyTo: activity.id }))
  const view = j.view(id, team[1].id)
  assert.doesNotMatch(JSON.stringify(view), /sensitive lookup|private-0|reason-0/)
  assert.doesNotMatch(j.owner(id, { type: 'cancel', confirm: true }).report ?? '', /sensitive lookup|private-0|reason-0/)
})

test('goal consensus cannot bypass discussion or the report review; retains the exact result', () => {
  const { j, id, send, live, propose, call, vote, review } = setup()
  live()
  const done = (i: number) => send(i, { type: 'done', text: `recommendation ${i}` })
  assert.throws(()=>done(2))
  const m = propose()
  assert.throws(() => done(1))
  call(m.id, m.challenger)
  for (let i = 0; i < 3; ++i) vote(i, m.id, false)
  assert.throws(()=>done(0))
  review()
  done(0); done(1)
  assert.throws(() => done(1))
  assert.equal(j.get(id).status, 'live')
  const final = done(2)
  assert.equal(final.status, 'completed')
  for (const detail of ['Pick a plan', 'Plan A', 'Lower cost', 'rejected']) assert.ok(final.report?.includes(detail))
  assert.throws(() => j.owner(id, { type: 'cancel', confirm: true }))
  assert.deepEqual(j.get(id), final)
})

test('clock starts on join, freezes even while stalled, only owner extends; cancellation preserves history', () => {
  const { j, id, clock, live, send } = setup()
  j.system(id, { type: 'stall', text: 'offline' })
  assert.equal(j.owner(id, { type: 'guide', text: 'retry' }).status, 'inviting')
  j.owner(id, { type: 'time', minutes: 1 })
  const deadline = live().deadline!
  j.system(id, { type: 'stall', text: 'stuck' })
  assert.throws(() => send(0, { type: 'say', text: 'oops' }))
  clock.now = deadline
  assert.throws(() => send(0, { type: 'done', text: 'too late' }))
  assert.equal(j.get(id).status, 'expired')
  assert.throws(() => j.owner(id, { type: 'guide', text: 'retry' }))
  assert.throws(() => send(0, { type: 'extend', minutes: 1 } as unknown as SeatAction))
  clock.now += 30_000
  const extended = j.owner(id, { type: 'extend', minutes: 3 })
  assert.equal(extended.deadline, clock.now + 180_000)
  assert.equal(extended.status, 'live')
  const before = j.system(id, { type: 'stall', text: 'stuck' })
  const cancelled = j.owner(id, { type: 'cancel', confirm: true })
  assert.equal(cancelled.status, 'cancelled')
  assert.ok(cancelled.report)
  assert.ok(cancelled.entries.length > before.entries.length)
  assert.throws(() => j.owner(id, { type: 'extend', minutes: 1 }))
})

test('only system verifies; notebook scoped to prior project rooms, partial votes stay hidden on defer', () => {
  const { j, id, team, live, send, propose, call, vote } = setup()
  live()
  const note = { type: 'note', label: 'promising', text: 'finding', source: 'experiment' } as const
  send(0, note)
  assert.throws(() => send(1, { ...note, label: 'verified' } as unknown as SeatAction))
  j.system(id, { type: 'verify', text: 'test passed', source: 'transcript' })
  const m = propose()
  call(m.id, m.challenger); vote(0, m.id, true)
  assert.equal(j.owner(id, { type: 'defer', motion: m.id }).motions[0].status, 'deferred')
  assert.doesNotMatch(JSON.stringify(j.view(id, seats[1].id)), /reason-0/)
  const next = j.create(input(), team)
  assert.equal(next.notebook.length, 2)
  assert.equal(next.notebook[1].room, id)
  assert.equal(j.create(input(), team).notebook.length, 2)
  const others = team.map(s => ({ ...s, project: 'other' }))
  assert.equal(j.create({ ...input(others), project: 'other' }, others).notebook.length, 0)
})

test('deletion needs confirmation and the exact archived revision, never an active or expired one', () => {
  const { j, id, live, clock } = setup()
  const remove = () => j.remove({ room: id, revision: j.get(id).revision, confirm: true })
  assert.throws(remove, /stop|finish/i)
  const active = live()
  assert.throws(remove, /stop|finish/i)
  j.system(id, { type: 'stall', text: 'Paused' })
  assert.throws(remove, /stop|finish/i)
  clock.now = active.deadline!
  assert.throws(remove, /stop|finish/i)
  const expired = j.get(id)
  assert.equal(expired.status, 'expired')
  const archived = j.owner(id, { type: 'cancel', confirm: true })
  assert.throws(() => j.remove({ room: id, revision: expired.revision, confirm: true }), /changed/i)
  assert.throws(() => j.remove({ room: id, revision: archived.revision, confirm: false as never }), /confirm/i)
  assert.deepEqual(j.get(id), archived)
})

test('one transaction removes the legacy room, audit and inherited copies, not other authored records', () => {
  const dir = mkdtempSync(join(tmpdir(), 'archive-'))
  cleanup.push(() => rmSync(dir, { recursive: true }))
  const path = join(dir, 'rooms.db')
  const { j, team, id, clock } = setup(3, path)
  j.system(id, { type:'verify', text:'Remove this note', source:'file:1' })
  const archived = j.owner(id, { type:'cancel', confirm:true })
  const second = j.create(input(), team)
  const keep = j.system(second.id, { type:'verify', text:'Keep my note', source:'file:2' })
  assert.equal(keep.notebook.length, 2)
  const request = { room:id, revision:archived.revision, confirm:true } as const
  const db = new Database(path)
  try {
    db.query("UPDATE rooms SET state = json_remove(state, '$.topics', '$.reviews', '$.outputs') WHERE id = ?").run(id)
    db.exec("CREATE TRIGGER prevent BEFORE DELETE ON rooms BEGIN SELECT RAISE(ABORT, 'refused'); END")
    assert.throws(() => j.remove(request), /refused/)
    assert.deepEqual(j.get(second.id), keep)
    assert.equal(db.query("SELECT room FROM actions WHERE room = ?").all(id).length, archived.revision)
    db.exec('DROP TRIGGER prevent')
    const other = new Journal(path, () => clock.now)
    cleanup.push(() => other.close())
    other.remove(request)
    assert.throws(() => j.remove(request), /Unknown conference/)
    assert.throws(() => j.get(id), /Unknown conference/)
    assert.deepEqual(db.query('SELECT room FROM actions WHERE room = ?').all(id), [])
    assert.equal(db.query('SELECT room FROM actions WHERE room = ?').all(second.id).length, keep.revision)
    assert.deepEqual(j.list().map(r => r.id), [second.id])
    const notebook = keep.notebook.filter(n => n.room === second.id)
    assert.deepEqual(j.get(second.id), { ...keep, notebook })
    assert.deepEqual(j.create(input(), team).notebook, notebook)
  } finally { db.close() }
})

test('two handles share ordered history, invalid actions roll back, restart preserves state', () => {
  const dir = mkdtempSync(join(tmpdir(), 'journal-'))
  cleanup.push(() => rmSync(dir, { recursive: true }))
  const file = join(dir, 'test.db')
  const { j, id, clock, live, send } = setup(3, file)
  live()
  const second = new Journal(file, () => clock.now)
  cleanup.push(() => second.close())
  const before = send(0, { type: 'say', text: 'first' })
  assert.throws(() => second.agent(id, seats[1].id, { type: 'say', text: ' ' }))
  assert.deepEqual(second.get(id), before)
  const after = second.agent(id, seats[1].id, { type: 'say', text: 'second' })
  assert.equal(after.revision, before.revision + 1)
  assert.deepEqual(j.get(id), after)
  assert.equal(new Set(after.entries.map(e => e.id)).size, after.entries.length)
  assert.equal(j.list()[0].status, 'live')
  clock.now = after.deadline ?? 0
  const expired = j.get(id)
  assert.ok(expired.report)
  const resumed = second.owner(id, { type: 'extend', minutes: 5 })
  const db = new Database(file, { readonly: true })
  try {
    const rows = db.query('SELECT revision FROM actions WHERE room = ? ORDER BY revision').all(id)
    assert.deepEqual(db.query("SELECT report FROM actions WHERE room = ? AND kind = 'expire'").get(id), { report: expired.report })
    assert.deepEqual(rows, Array.from({ length: resumed.revision }, (_, n) => ({ revision: n + 1 })))
  } finally { db.close() }
})

test('invitations can be retried; pre-live cancellation never reveals sealed openings', () => {
  const { j, id, send, prepare, team } = setup()
  const defaults = input()
  Reflect.deleteProperty(defaults, 'minutes')
  assert.equal(j.create(defaults, team).minutes, 180)
  prepare(0)
  assert.throws(() => send(0, { type: 'compact' }))
  assert.throws(() => send(0, { type: 'join' }))
  assert.equal(send(1, { type: 'decline', text: 'away' }).status, 'stalled')
  assert.equal(j.owner(id, { type: 'guide', text: 'retry' }).members[1].status, 'invited')
  prepare(1)
  assert.throws(() => j.owner(id, { type: 'cancel', confirm: false } as unknown as { type: 'cancel'; confirm: true }))
  j.owner(id, { type: 'cancel', confirm: true })
  assert.doesNotMatch(JSON.stringify(j.view(id, seats[2].id)), /opening-0|opening-1|private-0|private-1/)
})

test('agent cannot reply to a secret ballot but can address it once revealed', () => {
  const { live, propose, call, vote, send } = setup()
  live()
  const m = propose()
  call(m.id, m.challenger)
  const ballot = vote(0, m.id, true).entries.at(-1)!
  const reply = { type: 'say', text: 'A response', replyTo: ballot.id, motion: m.id } as const
  assert.throws(() => send(1, reply))
  vote(1, m.id, true); vote(2, m.id, false)
  const message = send(1, reply).entries.at(-1)!
  assert.equal(message.motion, m.id)
  assert.equal(message.replyTo, ballot.id)
})

test('a rejected late action freezes the room durably, even across clock correction', () => {
  const { j, id, clock, live, send } = setup()
  const deadline = live().deadline!
  assert.throws(() => j.system(id, { type: 'expire' }))
  clock.now = deadline
  assert.throws(() => send(0, { type: 'say', text: 'late' }))
  clock.now -= 10
  assert.equal(j.list()[0].status, 'expired')
  assert.equal(j.system(id, { type: 'expire' }).entries.filter(e => e.kind === 'expire').length, 1)
  assert.equal(j.owner(id, { type: 'cancel', confirm: true }).status, 'cancelled')
})

test('shortening a live room past its deadline expires immediately and retains both actions', () => {
  const { j, id, clock, live } = setup()
  const before = live()
  clock.now += 61_000
  const after = j.owner(id, { type: 'time', minutes: 1 })
  assert.equal(after.revision, before.revision + 2)
  assert.equal(after.status, 'expired')
  assert.deepEqual(after.entries.slice(-2).map(e => e.kind), ['time', 'expire'])
})

test('every supported panel size waits for the last ballot and rounds two thirds upward', () => {
  for (let size = 3; size <= 10; size++) {
    const threshold = Math.ceil(2 * size / 3)
    for (const approvals of [threshold - 1, threshold]) {
      const { live, propose, call, vote } = setup(size)
      live()
      const m = propose()
      call(m.id, m.challenger)
      for (let i = 0; i < size; i++) {
        const motion = vote(i, m.id, i < approvals).motions[0]
        assert.equal(motion.status, i < size - 1 ? 'voting' : approvals === threshold ? 'approved' : 'rejected')
      }
    }
  }
})
