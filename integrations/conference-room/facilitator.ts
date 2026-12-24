import { readFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { agentAction } from './journal-domain.ts'
import type { RestrictedGroup } from '#host/integration-contract.ts'
import type { Member, Motion, Room, SeatAction, SystemAction } from './contract.ts'
import { decode, type Verb, type Response } from './protocol.ts'
import type { Library } from './research.ts'

class InvalidContribution extends Error {}

const instructions = readFileSync(new URL('./prompts/participant.md', import.meta.url), 'utf8')
const examples: Record<Verb, object> = {
  ack: {type:'ack', files:['exact relative path'], focus:'keywords to look for'},
  decline: {type:'decline', text:'why this is unrelated or you cannot participate'},
  opening: {type:'opening', notes:'private agenda and reminders', text:'your independent position, reasoning and citation', source:'exact relative path:line'},
  look: {type:'look', files:['exact relative path'], focus:'keywords'},
  say: {type:'say', text:'a concrete reply, objection, question or answer', finding:{label:'promising', text:'optional new insight for the notebook', source:'citation or message id'}},
  propose: {type:'propose', text:'a single actionable decision', rationale:'why this choice and not alternatives', evidence:['file:line or an explicit uncertainty'], parents:[]},
  withdraw: {type:'withdraw', text:'what invalidated the proposal'},
  vote: {type:'vote', yes:true, reason:'your own reasoning, including any test still needed'},
  done: {type:'done', text:'your conclusion', next:null},
  more: {type:'more', text:'one unanswered question and how its answer changes a remaining decision'},
  note: {type:'note', label:'disputed', text:'new finding', source:'citation or message id'},
}
export interface Floor {
  get(): Room
  view(by: string): Room
  submit(by: string, action: SeatAction): Room
  system(action: SystemAction): Room
  signal: AbortSignal
  group: RestrictedGroup
  library: Promise<Library>
  pace?(ms: number, signal: AbortSignal): Promise<void>
}
const working: Partial<Record<Verb,string>> = {
  ack:'Reviewing the invitation…', opening:'Preparing an opening…', propose:'Drafting a proposal…',
  say:'Preparing a reply…', vote:'Voting…', done:'Reviewing the goal…',
}
const describe = (m: Member) => ({id:m.id, name:m.name, role:m.role, agenda:m.agenda})
const pending = (room: Room) => room.motions.find(m => m.status === 'open' || m.status === 'voting')
const responder = (room: Room, id: string) => {
  const member = room.members.find(s => s.id === id)
  if (!member) throw Error('Participant no longer belongs to this room.')
  return member
}

/** Only a restricted projection, never the owner timeline, crosses a provider boundary. */
function brief(room: Room, seat: Member) {
  const context = { conference:room.title, goal:room.goal, you:describe(seat), colleagues:room.members.map(describe) }
  const guidance = room.entries.filter(e => e.kind === 'guide').slice(-3)
  if (room.status === 'inviting') return { ...context, guidance }
  return { ...context, yourNotes:seat.notes, openings:room.members.map(m => [m.id, m.opening]),
    settled:room.motions.flatMap((m, i) => m.status === 'approved' ? [{decision:i+1, text:m.text}] : []).slice(-12),
    proposals:room.motions.slice(-5), notebook:room.notebook.slice(-12),
    discussion:room.entries.filter(e => e.by !== 'system' && ['say','propose','vote','done'].includes(e.kind)).slice(-20),
    guidance }
}

// Lineage belongs to the host. An approval is never a revision target.
function validateContribution(view: Room, id: string, decoded: Response) {
  if (decoded.type === 'done' && decoded.next && view.motions[decoded.next.decision - 1]?.status !== 'approved') {
    throw Error('Use a decision number from settled or set next to null.')
  }
  if (decoded.type !== 'propose') return
  const current = pending(view)
  const revised = new Set(view.motions.flatMap(m => m.parents))
  const parents = decoded.parents?.filter(p => !revised.has(p) && view.motions.some(m =>
    m.id === p && (m.status === 'rejected' || m.status === 'withdrawn'))) ?? []
  decoded.parents = current ? [current.id, ...parents] : parents
  // Repair domain-invalid drafts without mutating a live snapshot or retrying a failed write.
  agentAction(structuredClone(view), id, decoded, Date.now())
}

type Finding = Omit<Extract<Response, {type:'note'}>, 'type'>

export async function facilitate(floor: Floor): Promise<void> {
  const { signal, group } = floor
  const book = await floor.library
  signal.throwIfAborted()
  const check = (room?: Room) => {
    signal.throwIfAborted()
    room ??= floor.get()
    signal.throwIfAborted()
    if (room.deadline !== undefined && room.deadline <= Date.now()) throw Error('Time has expired.')
    if (!['inviting','live'].includes(room.status)) throw Error('Discussion paused.')
    return room
  }
  const initial = check()
  const submit = (id: string, action: SeatAction) => { check(); return floor.submit(id, action) }
  const activity = (agent: string, text: string, working: boolean) => {
    check()
    check(floor.system({ type:'log', agent, working, text }))
  }
  const ask = async <T extends Verb>(id: string, allowed: readonly T[], task: string, extra = '') => {
    const view = check(floor.view(id))
    const seat = responder(view, id)
    const context = JSON.stringify(brief(view, seat))
    let correction = ''
    for (let trial = 0; trial < 2; trial++) {
      // A retry asks directly for the contribution, without optional detours or the large catalogue.
      // Never narrow a decision: decline, withdraw, disagreement and a request for more work remain available.
      const optional = allowed.includes('look' as T)
      const choices = trial && optional ? allowed.filter(t => t !== 'look' && t !== 'note') : allowed
      const sources = optional ? trial ? '' : 'You may first request one lookup or notebook entry. ' + extra : extra
      const prompt = [context, task, sources, correction,
        'One JSON object, not an array. Use the literal type and only the shown keys. Keep prose under 700 characters. File, source and evidence strings under 300 characters each; no duplicate items.',
        `Allowed: ${JSON.stringify(choices.map(t => examples[t]))}`].join('\n')
      activity(id, trial ? 'Correcting the reply format…' : working[allowed[0]] ?? 'Preparing a reply…', true)
      const result = await group.ask(id, instructions, prompt, signal)
      check()
      if (result.effort !== seat.effort) throw Error(`Unexpected thinking effort for ${seat.name}.`)
      let decoded: Extract<Response, {type:T}>
      try {
        decoded = decode(result.text, choices)
        validateContribution(view, id, decoded)
      } catch (error) {
        const problem = error instanceof Error ? error.message : 'Invalid format.'
        if (trial) throw new InvalidContribution(`${seat.name} did not return a valid response: ${problem}`)
        correction = `${problem} Use an exact shape below, no extra keys. Never repeat an existing decision. Prefer say if no new motion is needed and say is allowed.`
        continue
      }
      if (decoded.type === 'ack' || decoded.type === 'decline') floor.system({ type:'log', text:`${seat.name} · ${seat.engine} · ${result.model} · ${result.effort}` })
      return decoded
    }
    throw Error('No valid response.')
  }

  const catalogue = (member: Member) => book.index([member.role, member.agenda, initial.goal].join(' '))
  const lookup = async (member: Member, request: Extract<Response, {type:'ack'|'look'}>) => {
    const available = catalogue(member)
    const chosen = request.files.filter(file => available.includes(file))
    const files = chosen.length ? chosen : available.slice(0, 3)
    if (files.length) activity(member.id, 'Researching project files…', true)
    let excerpts = files.length ? await book.read(files, request.focus, signal) : 'No readable project material.'
    activity(member.id, files.length ? `Read: ${files.join(', ')}` : 'No readable project files.', false)
    if (initial.web && request.search) {
      activity(member.id, 'Checking public sources…', true)
      const web = await book.search(request.search, signal).catch(() => 'No public result.')
      excerpts += `\nUnverified public results:\n${web}`
      activity(member.id, web === 'No public result.' ? web : 'Reviewed public results (unverified).', false)
    }
    return excerpts
  }
  const indexFor = (member: Member) => {
    const files = catalogue(member)
    const sources = files.length ? `Project file index: ${JSON.stringify(files)}. Choose 1 to 4 exact paths.` : 'No files. Use files: [] and discuss the question from the brief.'
    return `${sources} ${initial.web ? 'For a public concept only you may add a search string field to a lookup.' : 'No web lookup.'}`
  }
  const prepare = async (member: Member) => {
    const { id } = member
    if (member.status === 'ready' || member.status === 'joined') return
    let sources: string
    if (member.status === 'invited') {
      const invitation = await ask(id, ['ack','decline'], 'You have been invited. Acknowledge the goal and choose relevant project material for your independent research, or decline.', indexFor(member))
      if (invitation.type === 'decline') { submit(id, invitation); return }
      submit(id, {type:'ack'})
      sources = await lookup(member, invitation)
    } else {
      sources = member.notes ?? await lookup(member, {type:'look',files:[],focus:member.agenda})
    }
    const opening = await ask(id, ['opening'], 'Review your research. Draft your position before seeing others. Give one exact source file:line from the numbered excerpts, or "unverified" if none. Keep your private notes separate.', sources)
    if (member.status !== 'preparing') submit(id, {type:'prepare',notes:opening.notes})
    if (member.percent > 50 && !member.compacted) {
      activity(id, 'Condensing notes…', true)
      await group.compact(id, member.notes ?? opening.notes, signal)
      submit(id, {type:'compact'})
    }
    const quote = book.quote(opening.source)
    if (quote) { check(); floor.system({type:'verify',text:quote,source:opening.source}) }
    submit(id, {type:'ready',opening:opening.text})
  }
  if (initial.status === 'inviting') {
    await Promise.all(initial.members.map(prepare))
    for (const member of initial.members) if (member.status !== 'joined') submit(member.id, { type:'join' })
  }
  const discussion = async <T extends 'say' | 'propose' | 'withdraw'>(member: Member, verbs: T[], task: string) => {
    // One bounded research or notebook move per intervention. It cannot itself cast a ballot.
    const first = await ask<'look' | 'note' | 'say' | 'propose' | 'withdraw'>(member.id, [...verbs,'look','note'], task, indexFor(member))
    if (first.type === 'look') return ask(member.id, verbs, task, await lookup(member, first))
    if (first.type === 'note') { save(member.id, first); return ask(member.id, verbs, task) }
    // The decoder has already restricted this to the supplied verbs.
    return first as Extract<Response, { type: T }>
  }
  const save = (id: string, finding: Finding) => {
    if (!check().notebook.some(n => n.label === finding.label && n.text === finding.text.trim())) {
      submit(id, {type:'note', ...finding})
    }
  }
  const say = (id: string, reply: {text:string; finding?:Finding}, motion?: string) => {
    const thread = floor.view(id).entries.filter(e => e.by !== id && ['guide','say','propose'].includes(e.kind))
    const replyTo = (thread.findLast(e => motion && e.motion === motion) ?? thread.at(-1))?.id
    const entry = submit(id, {type:'say',text:reply.text,...(motion ? {motion} : {}),...(replyTo ? {replyTo} : {})}).entries.at(-1)!
    if (reply.finding) save(id, reply.finding)
    return entry
  }
  const debate = async (motion: Motion) => {
    const { id, author, challenger } = motion
    const room = check()
    const order = [responder(room, challenger), ...room.members.filter(m => m.id !== challenger && m.id !== author)]
    for (const member of order) {
      if (room.entries.some(e => e.kind === 'say' && e.motion === id && e.by === member.id)) continue
      const task = member.id === challenger ? 'You are the rotating challenger. Explain the strongest objection or failure case. Ask for a concrete answer.' : 'Reply to a colleague. Add a different consideration or answer a question from your specialty.'
      const reply = await discussion(member, ['say'], `${task} Current proposal: ${motion.text}`)
      say(member.id, reply, id)
    }
    // Only superseding an open parent uses the amendment. The journal survives interruption.
    const amended = room.motions.some(m => motion.parents.includes(m.id) && m.status === 'superseded')
    const reply = amended
      ? await discussion(responder(room, author), ['say'], 'Answer the objections. This amendment now goes to a vote as written.')
      : await discussion(responder(room, author), ['say','propose','withdraw'], 'Answer objections with say to call a vote. Only for a material change, propose one amendment with new reasons or evidence. Withdraw only if invalidated.')
    if (reply.type === 'propose') submit(author, reply)
    else {
      say(author, reply, id)
      submit(author, {type:reply.type === 'withdraw' ? 'withdraw' : 'call',motion:id})
    }
  }
  const vote = async (motion: Motion) => {
    await Promise.all(check().members.filter(m => !motion.votes.some(v => v.by === m.id)).map(async member => {
      const ballot = await ask(member.id, ['vote'], `Cast your independent secret ballot on this exact proposal: ${motion.text}. yes=true to adopt it, false to reject. Give your reason.`)
      submit(member.id, {...ballot,motion:motion.id})
    }))
  }
  const start = check()
  if (!start.motions.length) {
    // A missing draft is not a veto. Each already-joined seat gets at most one opportunity to chair.
    // Never transfer a ballot, an objection, an amendment or confirmation to another agent.
    for (const chair of start.members) {
      try {
        const proposal = await discussion(chair, ['propose'], 'Propose a single concrete decision. Give the decision in text, the tradeoff in rationale, and up to four short source strings in evidence. Use parents: [].')
        submit(chair.id, proposal)
        break
      } catch (error) {
        if (!(error instanceof InvalidContribution)) throw error
        activity(chair.id, 'Could not publish a valid proposal. Passing the floor.', false)
      }
    }
    if (!check().motions.length) throw Error('No participant returned a valid first proposal. No decision was recorded.')
  }
  let followups = 0
  let started = Date.now()
  for (;;) {
    const motion = pending(check())
    if (motion?.status === 'open') { await debate(motion); continue }
    if (motion) await vote(motion)
    const result = check()
    if (pending(result)) throw Error('A decision is still pending.')
    // Simultaneous final positions prevent a visible early majority from silencing dissent.
    const conclusions = await Promise.all(result.members.filter(m => !result.done.includes(m.id)).map(async m => ({ id:m.id,
      action:await ask(m.id, ['done','more'], 'Has deliberation answered the goal, including by rejection or a conditional plan? Independently choose whether to continue in your own chat after everyone finishes. In done set next to null to stop, or {"decision":1,"step":"your concrete next step"} using an actual decision number in settled. Do not assign anyone else or repeat their work. Use more only for a material unanswered question this room can address now, not further editing or missing implementation evidence.') })))
    const questions = conclusions.filter(c => c.action.type === 'more')
    if (!questions.length) {
      for (const {id, action} of conclusions) if (action.type === 'done') submit(id, action)
      return
    }
    for (const {id, action} of conclusions) {
      if (action.type === 'done') activity(id, 'Reviewed the goal.', false)
      else {
        const entry = say(id, action)
        save(id, {label:'disputed', text:entry.text, source:entry.id})
      }
    }
    // Each cycle has bounded interventions, lookups and repairs. Allow two prompt follow-ups,
    // then space out fast cycles rather than burning the remaining time on provider calls.
    const room = check()
    if (room.deadline === undefined) throw Error('Missing discussion deadline.')
    const chair = room.members[(start.motions.length + 1 + followups) % room.members.length]
    if (followups >= 2) {
      const cadence = Math.min(180_000, 15_000 * 2 ** Math.min(4, followups - 2))
      const until = Math.min(room.deadline, started + cadence)
      const ms = until - Date.now()
      if (ms > 0) {
        if (until < room.deadline) activity(chair.id, 'Next follow-up at ' + new Date(until).toLocaleTimeString(), false)
        if (floor.pace) await floor.pace(ms, signal)
        else await delay(ms, undefined, {signal})
        check()
      }
    }
    started = Date.now()
    followups++
    const reply = await discussion(chair, ['say','propose'], `Use the notebook to answer the unresolved questions with say. State a conditional answer or a specific evidence gap if needed. Only propose if a separate decision is necessary. Never revisit a settled decision. Only rejected or withdrawn motions can be revised, with their IDs in parents and new reasons. Questions: ${JSON.stringify(questions.map(q => q.action.text))}`)
    if (reply.type === 'say') say(chair.id, reply)
    else submit(chair.id, reply)
  }
}
