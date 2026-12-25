import { counted } from './contract.ts'
import type { Concern, Grouping, Motion, Room, Topic } from './contract.ts'

/** Stable concern identifiers do not change when a group splits or a new issue arrives. */
export function submissions(room: Room) {
  const requested = (room.outputs ?? []).map((question, i) => ({
    id:'G'+(i+1), by:'user', question, position:'Requested deliverable', evidence:[] as string[], challenge:'', change:'',
  }))
  const original = room.members.flatMap(m => (m.dossier?.concerns ?? []).map(concern => ({by:m.id, concern})))
  return [...requested, ...original.concat(room.extra ?? []).map(({by, concern}, i) => ({id:'C'+(i+1), by, ...concern}))]
}

export function validateConcern(c: Concern) {
  if (!c || !Array.isArray(c.evidence) || !c.evidence.length ||
    ![c.question,c.position,c.challenge,c.change,...c.evidence].every(v => typeof v === 'string' && v.trim())) {
    throw Error('Each concern needs a question, position, evidence or uncertainty, challenge and change condition.')
  }
}

function newTopic(group: Grouping, index: number): Topic {
  return { id:'T'+(index+1), title:group.title.trim(), owner:group.owner, concerns:group.concerns, status:'open' }
}

export function reconcile(room: Room, groups: Grouping[]) {
  if (room.topics?.length || !groups.length) throw Error('Organize the submitted questions once.')
  const remaining = new Set(submissions(room).map(c=>c.id))
  const arranged = groups.map((g,i) => {
    if (!g.title.trim() || !room.members.some(m=>m.id===g.owner) || !g.concerns.length ||
      g.concerns.filter(id=>id.startsWith('G')).length>1 || !g.concerns.every(id=>remaining.delete(id))) {
      throw Error('Use each concern ID exactly once, a real owner and at most one requested output per subject.')
    }
    return newTopic(g,i)
  })
  if (remaining.size) throw Error('Missing concerns: '+[...remaining].join(', '))
  room.topics = arranged
  room.agendaChecks = []
}

export function reviseAgenda(room: Room, by: string, split: string[], add: Concern[]) {
  const items = new Map(submissions(room).map(c=>[c.id,c]))
  const topics = room.topics
  if (!topics?.length || room.agendaChecks?.includes(by) || !split.every(id=>items.has(id))) throw Error('Check each agenda once with submitted IDs.')
  for (const id of split) {
    const group = topics.find(t=>t.concerns.includes(id))
    if (!group || group.concerns.length===1) continue
    const c = items.get(id)!
    group.concerns = group.concerns.filter(ref=>ref!==id)
    group.title = items.get(group.concerns[0])!.question
    const owner = items.get(group.concerns[0])!.by
    if (owner!=='user') group.owner = owner
    topics.push(newTopic({owner:c.by==='user'?by:c.by,title:c.question,concerns:[id]}, topics.length))
  }
  for (const c of add) raise(room,by,c)
  room.agendaChecks!.push(by)
}

export function raise(room: Room, by: string, concern: Concern) {
  validateConcern(concern)
  if (!room.topics?.length) throw Error('Reconcile the opening agendas first.')
  const key = (value:string) => value.toLowerCase().trim().replace(/\s+/g,' ')
  if (submissions(room).some(c=>key(c.question)===key(concern.question))) throw Error('Raise a distinct question, not an existing one.')
  ;(room.extra ??= []).push({by,concern})
  room.topics.push(newTopic({title:concern.question, owner:by, concerns:[submissions(room).at(-1)!.id]}, room.topics.length))
  invalidateReview(room)
}

export function invalidateReview(room: Room) {
  delete room.draft
  room.reviews = []
  room.done = []
}

export function subject(room: Room, id?: string) {
  const topic = room.topics?.find(t=>t.id===id)
  if (!topic || topic.status!=='open' || room.agendaChecks?.length!==room.members.length) {
    throw Error('Choose one open subject after every specialist has checked the agenda.')
  }
  return topic
}

export function recordResult(room: Room, m: Motion) {
  const t = room.topics?.find(t=>t.id===m.topic)
  if (!t) return
  t.status = m.status==='approved'?'decided':m.status==='deferred'?'deferred':'rejected'
  t.outcome = m.text
  t.evidence = m.evidence.slice()
}

export function unresolved(room: Room, motion: Motion) {
  const thread = room.entries.filter(e=>e.motion===motion.id && e.kind==='say')
  return thread.filter(e=>e.objection && !thread.some(r=>r.by===e.by && r.replyTo===e.id && r.objection!==undefined))
}

export function allCovered(room: Room) {
  if (!room.topics?.length || room.agendaChecks?.length!==room.members.length || room.topics.some(t=>t.status==='open'||!t.outcome)) return false
  const ids = new Set(room.topics.flatMap(t=>t.concerns))
  return submissions(room).every(c=>ids.has(c.id))
}

const cell = (text:string) => text.replaceAll('|','\\|').replace(/[\r\n]+/g,' ').trim()

/** The rapporteur writes the brief. Adopted text, outstanding gaps and dissent are added
 * from the journal *before* peer review. Commentary cannot replace a ballot. */
export function reviewedDraft(room:Room, summary:string, body:string) {
  if (!allCovered(room)) throw Error('Account for every question before drafting the report.')
  if (/<\/?(?:script|iframe|img|object|style|details|summary)\b|!\[|<!--|\]\(\s*(?:file:|javascript:|data:|\/|~)/i.test(summary+'\n'+body)) {
    throw Error('Use plain Markdown, with public http or https links only. No images, HTML or file links.')
  }
  return written(room, summary, body)
}

/** A brief closed by the Facilitator. The decisions, ballots and sources under it come from the journal, not from the writer. */
export const facilitatedReport = (room:Room, body:string) => written(room, '', body)

function written(room:Room, summary:string, body:string) {
  const topics = room.topics!
  const partial = topics.some(t=>t.status==='blocked'||t.status==='deferred')
  const outcomes = topics.map(t=>'| '+[t.title,t.status,t.outcome!].map(cell).join(' | ')+' |')
  const dissent = room.motions.filter(m=>counted(room,m)).flatMap(m=>m.votes
    .filter(v=>v.yes!==(m.status==='approved')).map(v=>{
      const author=room.members.find(s=>s.id===v.by)!
      return '- **'+author.name+' ('+(v.yes?'yes':'no')+') · '+m.topic+'**: '+v.reason
    }))
  const trace = topics.map(t=>{
    const m = room.motions.find(m=>m.topic===t.id && (m.status==='approved'||m.status==='rejected'))
    return ['**'+t.id+' · '+t.title+'**', m?.rationale, ...(t.evidence ?? []).map(src=>'- '+src)].filter(Boolean).join('\n')
  })
  return [
    '# '+room.title, partial?'**Partial result.** Some questions are blocked or deferred.':'', summary,
    body, '## Decisions and unresolved questions',
    ['| Subject | Outcome | Exact result |','| --- | --- | --- |',...outcomes].join('\n'),
    ...(dissent.length?['## Minority positions',dissent.join('\n')]:[]),
    '<details><summary>Reasons and sources</summary>', ...trace, '</details>',
  ].filter(Boolean).join('\n\n')
}
