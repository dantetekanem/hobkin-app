import type { Member, Motion, Room, SeatAction, Topic } from './contract.ts'
import { Contributions, InvalidContribution, type Floor } from './contributions.ts'
import { submissions, unresolved } from './deliberation.ts'
import { requirePartition } from './evidence-review.ts'
import { referenceLine } from './sources.ts'
import { agentAction } from './journal-domain.ts'
import type { Response } from './protocol.ts'
export type { Floor } from './contributions.ts'

type Proposal=Extract<Response,{type:'propose'}>
type Reply=Extract<Response,{type:'say'}>
const pending=(r:Room)=>r.motions.find(m=>m.status==='open'||m.status==='voting')
const preview=(r:Room,id:string,action:SeatAction)=>agentAction(structuredClone(r),id,action,Date.now())
const quote=(c:Contributions,source:string)=>c.evidence.quote(source)??c.book.quote(source)??referenceLine(c.evidence.sources?.reference??'',source)

async function prepare(c:Contributions, seat:Member) {
  if(seat.status==='ready'||seat.status==='joined') return
  const {id}=seat
  const room = c.check()
  if (room.prepared) {
    // The opening itself is this seat’s acceptance, not a separate research turn.
    if (!c.floor.preparedOpening) throw Error('Completed research is unavailable. No new research was started.')
    const opening = await c.ask(id,['opening','decline'],'prepared')
    if (opening.type === 'decline') { c.submit(id,opening); return }
    if (seat.status === 'invited') c.submit(id,{type:'ack'})
    return seal(c,seat,opening)
  }
  if (room.noResearch) {
    // Existing durable agents bring their already-completed session context directly: acknowledge, state opening + agenda.
    const opening = await c.ask(id,['opening','decline'],'ready-context')
    if (opening.type === 'decline') { c.submit(id,opening); return }
    if (seat.status === 'invited') c.submit(id,{type:'ack'})
    return seal(c,seat,opening)
  }

  let excerpts:string
  if(seat.status==='invited') {
    const ack=await c.ask(id,['ack','decline'],'ack',{extra:c.catalogue(seat)})
    if(ack.type==='decline') {c.submit(id,ack);return}
    c.submit(id,{type:'ack'})
    excerpts=await c.lookup(seat,ack)
  } else excerpts=seat.notes??await c.lookup(seat,{type:'look',files:[],focus:seat.agenda})

  const sources=c.evidence.sources
  const summaries:string[]=[]
  const selected:string[]=[]
  let inspected=0
  if(sources) {
    const reference=sources.origin+'\n'+sources.reference
    for(const batch of c.evidence.pages) {
      const response=await c.ask(id,['screen'],'screen',{
        extra:reference+'\nSource records: '+JSON.stringify(batch),
        validate:answer=>requirePartition(batch,answer),
      })
      inspected+=batch.length
      summaries.push(JSON.stringify(response))
      selected.push(...response.picks)
      c.activity(id,'Reviewed '+inspected+' of '+sources.records.length+' records · '+sources.origin,false)
    }
    excerpts=[reference,excerpts,...summaries,c.evidence.material(selected,64000)].join('\n')
  }
  const opening=await c.research(id,['opening'],'opening',{extra:excerpts})
  await seal(c,seat,opening,sources ? inspected : undefined)
}

async function seal(c:Contributions, seat:Member, opening:Extract<Response,{type:'opening'}>, inspected?:number) {
  const {id}=seat
  if(seat.status!=='preparing') c.submit(id,{type:'prepare',notes:opening.notes})
  if(seat.percent>50 && !seat.compacted) {
    c.activity(id,'Condensing notes…',true)
    await c.floor.group.compact(id,seat.notes??opening.notes,c.floor.signal)
    c.submit(id,{type:'compact'})
  }
  const source=quote(c,opening.source)
  if(source) {c.check(); c.floor.system({type:'verify',text:source,source:opening.source})}
  c.submit(id,{type:'ready',opening:opening.text,dossier:{
    findings:opening.findings,concerns:opening.concerns,...(inspected !== undefined ? {inspected} : {}),
  }})
}

// A schema error may transfer the pen, never a vote, a challenge or another person's answer.
async function chair<T>(room:Room,first:string,draft:(id:string)=>Promise<T>) {
  const start=room.members.findIndex(m=>m.id===first)
  let last:unknown
  for(const seat of [...room.members.slice(start),...room.members.slice(0,start)]) {
    try {return await draft(seat.id)}
    catch(e) {if(!(e instanceof InvalidContribution)) throw e;last=e}
  }
  throw last
}

async function organize(c:Contributions) {
  const room=c.check()
  if(!room.topics?.length) {
    await chair(room,room.members[0].id,async id=>{
      const plan=await c.ask(id,['organize'],'organize',{validate:(a,r)=>{preview(r,id,a)}})
      c.submit(id,plan)
    })
  }
  const reviewing=c.check()
  const checks=await Promise.all(reviewing.members.filter(m=>!reviewing.agendaChecks?.includes(m.id)).map(async ({id})=>({
    id,answer:await c.ask(id,['agenda'],'agenda',{validate:(a,r)=>{preview(r,id,a)}})
  })))
  for(const {id,answer} of checks) {
    // Concurrent reviewers may flag the identical omission. Keep its first attribution.
    const known=new Set(submissions(c.check()).map(s=>s.question.trim().toLowerCase().replace(/\s+/g,' ')))
    c.submit(id,{...answer,add:answer.add.filter(a=>!known.has(a.question.trim().toLowerCase().replace(/\s+/g,' ')))})
  }
}

function scoped(topic:Topic,proposal:Proposal,current?:Motion): SeatAction {
  return {...proposal,topic:topic.id,parents:current?[current.id]:[]}
}
function material(c:Contributions,topic:Topic) {
  const r=c.check()
  const relevant=submissions(r).filter(q=>topic.concerns.includes(q.id))
  return c.evidence.linked([relevant,pending(r)?.evidence],35000)
}
function say(c:Contributions,id:string,reply:Reply,topic:Topic,m?:Motion,replyTo?:string,assess=false) {
  const result=c.submit(id,{type:'say',text:reply.text,topic:topic.id,motion:m?.id,replyTo,
    ...(assess?{objection:reply.objection===true}:{})})
  if(reply.finding) c.save(id,reply.finding)
  return result.entries.at(-1)!
}

async function introduce(c:Contributions,topic:Topic) {
  const room=c.check()
  const result=await chair(room,topic.owner,async id=>{
    const proposal=await c.research(id,['propose','observation'],'propose',{topic,extra:material(c,topic),validate:(a,r)=>{
      c.evidence.checkLinks([a.text,...a.evidence,...(a.type==='propose'?[a.rationale]:[])].join('\n'))
      if(a.type==='propose') preview(r,id,scoped(topic,a))
      else if(a.status==='resolved' && !a.evidence.some(s=>quote(c,s))) throw Error('A factual resolution needs a retrieved file:line or record:ID. Otherwise identify the gap as blocked.')
    }})
    return {id,proposal}
  })
  const {id,proposal}=result
  if(proposal.type==='propose') {c.submit(id,scoped(topic,proposal));return}
  // Facts need inspectable evidence, not a popularity vote. A contested assertion is not verified.
  const citations=proposal.evidence.map(s=>[s,quote(c,s)] as const)
  say(c,id,{type:'say',text:proposal.text},topic)
  const peers=await Promise.all(room.members.filter(s=>s.id!==id).map(async peer=>({
    by:peer.id,reply:await c.research(peer.id,['say'],'finding',{topic,extra:JSON.stringify({proposal,citations}),validate:a=>{
      if(a.objection===undefined) throw Error('Set objection true or false explicitly.')
    }})
  })))
  for(const p of peers) say(c,p.by,p.reply,topic)
  if(peers.some(p=>p.reply.objection)) {await c.pace();return}
  c.submit(id,{...proposal,topic:topic.id})
}

async function debate(c:Contributions,t:Topic,m:Motion) {
  const room=c.check()
  const {author,id}=m
  const evidence=material(c,t)
  const thread=room.entries.filter(e=>e.kind==='say'&&e.motion===id)
  const others=room.members.filter(s=>s.id!==author&&!thread.some(e=>e.by===s.id))
  const positions=await Promise.all(others.map(async ({id:by})=>({
    by,answer:await c.research(by,['say','raise'],by===m.challenger?'challenge':'discuss',{
      topic:t,extra:evidence,validate:(a,view)=>{
        if(a.type==='raise') preview(view,by,a)
        else if(a.objection===undefined) throw Error('State objection true or false explicitly.')
      },
    })
  })))
  for(const {by,answer} of positions) {
    if(answer.type==='raise') c.submit(by,answer)
    else say(c,by,answer,t,m,undefined,true)
  }
  if(positions.some(p=>p.answer.type==='raise')) return
  // The objector, not the chair, decides whether the answer is responsive.
  const open=unresolved(c.check(),m)
  const target=open[0]
  const answered=c.check().entries.some(e=>e.kind==='say' && e.motion===id && e.by===author && e.replyTo===target?.id)
  if(!answered && (target || !c.check().entries.some(e=>e.kind==='say'&&e.motion===id&&e.by===author))) {
    const response=await c.research(author,['say','propose','withdraw'],'answer',{
      topic:t,extra:evidence+'\nAddress this issue: '+JSON.stringify(target??'All replies to this version'),
      validate:(a,r)=>{
        if(a.type==='propose') {
          if(a.text.trim()===m.text.trim()) throw Error('Change the actual wording or answer with say.')
          c.evidence.checkLinks([a.text,a.rationale,...a.evidence].join('\n'))
          preview(r,author,scoped(t,a,m))
        }
      },
    })
    if(response.type==='propose') {c.submit(author,scoped(t,response,m));return}
    say(c,author,{type:'say',text:response.text,...(response.type==='say'?{finding:response.finding}:{})},t,m,target?.id)
    if(response.type==='withdraw') {c.submit(author,{type:'withdraw',motion:id});return}
  }
  if(target) {
    const answer=await c.research(target.by,['say'],'assess',{topic:t,extra:JSON.stringify(target),validate:a=>{
      if(a.objection===undefined) throw Error('Explicitly say whether to press the objection.')
    }})
    // A sharper follow-up replaces its parent and itself requires a direct answer.
    say(c,target.by,answer,t,m,target.id,true)
    if(answer.objection) await c.pace()
    if(unresolved(c.check(),m).length) return
  }
  c.submit(author,{type:'call',motion:id})
}

async function ballot(c:Contributions,t:Topic,m:Motion) {
  await Promise.all(c.check().members.filter(s=>!m.votes.some(v=>v.by===s.id)).map(async ({id})=>{
    const answer=await c.ask(id,['vote'],'vote',{topic:t,extra:'Exact text: '+m.text})
    c.submit(id,{...answer,motion:m.id})
  }))
}

async function publish(c:Contributions) {
  let room=c.check()
  const reporter=room.reporter??room.members.at(-1)!.id
  const references=room.prepared ? '' : c.evidence.sources?.reference??''
  const evidence=references+'\n'+c.evidence.linked([room.topics,room.members.map(m=>m.dossier)],room.prepared ? 35000 : 68000)
  if(!room.draft||room.reviews?.some(r=>!r.approved)) {
    const draft=await c.research(reporter,['draft'],'draft',{extra:evidence,validate:(a,r)=>{
      c.evidence.checkLinks(a.summary+'\n'+a.body)
      preview(r,reporter,a)
    }})
    room=c.submit(reporter,draft)
  }
  const reviews=await Promise.all(room.members.filter(s=>!room.reviews?.some(r=>r.by===s.id)).map(async ({id})=>({
    id,answer:await c.research(id,['review','raise'],'review',{extra:evidence,validate:(a,r)=>{preview(r,id,a)}}),
  })))
  const gaps=reviews.filter(r=>r.answer.type==='raise')
  if(gaps.length) {
    for(const {id,answer} of gaps) c.submit(id,answer)
    return false
  }
  for(const {id,answer} of reviews) c.submit(id,answer)
  if(c.check().reviews?.some(r=>!r.approved)) {await c.pace();return false}
  const conclusions=await Promise.all(room.members.filter(s=>!room.done.includes(s.id)).map(async ({id})=>({
    id,answer:await c.ask(id,['done','raise'],'done',{validate:(a,r)=>{preview(r,id,a)}})
  })))
  const issues=conclusions.filter(r=>r.answer.type==='raise')
  for(const {id,answer} of issues.length?issues:conclusions) c.submit(id,answer)
  return !issues.length
}

export async function facilitate(floor:Floor) {
  const c=new Contributions(floor,await floor.library)
  const initial=c.check()
  if(initial.requireSources && !c.evidence.rows.size) throw Error('This assignment needs a complete authorized source.')
  if(initial.status==='inviting') {
    await Promise.all(initial.members.map(m=>prepare(c,m)))
    for(const m of initial.members) if(m.status!=='joined') c.submit(m.id,{type:'join'})
  }
  await organize(c)
  for(;;) {
    const room=c.check()
    const m=pending(room)
    const topic=room.topics?.find(t=>m?t.id===m.topic:t.status==='open')
    if(!topic) {
      if(await publish(c)) return
    } else if(!m) await introduce(c,topic)
    else if(m.status==='open') await debate(c,topic,m)
    else await ballot(c,topic,m)
  }
}
