import { readFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import type { RestrictedGroup } from '#host/integration-contract.ts'
import type { Member, Room, SeatAction, SystemAction, Topic } from './contract.ts'
import { decode, type Response, type Verb } from './protocol.ts'
import { submissions } from './deliberation.ts'
import { Evidence, type Sources } from './evidence-review.ts'
import type { Library } from './research.ts'

export interface Floor {
  get(): Room
  view(by: string): Room
  submit(by: string, action: SeatAction): Room
  system(action: SystemAction): Room
  signal: AbortSignal
  group: RestrictedGroup
  preparedOpening?: RestrictedGroup['ask']
  library: Promise<Library>
  sources?: Sources
  pace?(ms: number, signal: AbortSignal): Promise<void>
}

export class InvalidContribution extends Error {}
const instructions = readFileSync(new URL('./prompts/participant.md',import.meta.url),'utf8')
const independent = readFileSync(new URL('./prompts/independent.md',import.meta.url),'utf8')
const stages = new Map(readFileSync(new URL('./prompts/stages.md',import.meta.url),'utf8').trim().split(/^## /m).slice(1).map(block=>{
  const [name,...lines]=block.trim().split('\n')
  return [name,lines.join('\n')] as const
}))
const concern = {question:'one question',position:'your recommendation',evidence:['specific source or missing evidence'],challenge:'strongest challenge',change:'what would change your position'}
const examples: Record<Verb, object> = {
  ack:{type:'ack',files:[],focus:'research keywords'},
  decline:{type:'decline',text:'why you cannot participate'},
  screen:{type:'screen',picks:[],hold:[],pass:[],summary:'batch findings'},
  opening:{type:'opening',notes:'private reminders',text:'your position and reasons',source:'exact file:line or record:ID',findings:'research dossier',concerns:[concern]},
  look:{type:'look',files:[],records:[],focus:'specific keywords'},
  organize:{type:'organize',groups:[{title:'one question',owner:'exact agent id',concerns:['C1']}]},
  agenda:{type:'agenda',split:[],add:[]},
  raise:{type:'raise',concern},
  observation:{type:'observation',status:'blocked',text:'answer or specific gap',evidence:['source']},
  say:{type:'say',text:'your answer or objection',objection:false},
  propose:{type:'propose',text:'one decision in full',rationale:'tradeoff and evidence',evidence:['exact source or uncertainty']},
  withdraw:{type:'withdraw',text:'what invalidated this proposal'},
  vote:{type:'vote',yes:true,reason:'your independent assessment'},
  draft:{type:'draft',summary:'decision first',body:'Markdown report'},
  review:{type:'review',approved:true,text:'what you checked or corrections required'},
  done:{type:'done',text:'your conclusion',next:null},
  note:{type:'note',label:'disputed',text:'new finding',source:'citation'},
}
const working:Partial<Record<Verb,string>>={
  ack:'Reviewing the assignment…', screen:'Comparing the complete source records…', opening:'Preparing my findings and agenda…',
  organize:'Reconciling the independent agendas…',agenda:'Checking subject coverage…',propose:'Drafting a proposal…',
  say:'Preparing a reply…',vote:'Voting…',draft:'Writing the decision report…',review:'Auditing the decision report…',done:'Reviewing the goal…',
}
const describe = (m:Member)=>({id:m.id,name:m.name,role:m.role,agenda:m.agenda})
function turnLabel(stage:string, topic?:Topic, trial=0) {
  const retry = trial ? ' (format fix)' : ''
  const about = topic ? ` · ${topic.title}` : ''
  const names: Record<string, string> = {
    'ready-context': 'Opening position & proposed agenda',
    prepared: 'Opening position & proposed agenda',
    ack: 'Acknowledge invitation',
    screen: 'Review source batch',
    opening: 'Opening position & proposed agenda',
    organize: 'Organize discussion agenda',
    agenda: 'Check agenda coverage',
    propose: `Propose decision${about}`,
    challenge: `Challenge proposal${about}`,
    discuss: `Discuss proposal${about}`,
    answer: `Answer objection${about}`,
    assess: `Assess answer${about}`,
    finding: `Check finding${about}`,
    vote: `Vote on proposal${about}`,
    draft: 'Draft final decision report',
    review: 'Audit final decision report',
    done: 'Final confirmation',
  }
  return (names[stage] ?? `Conference discussion${about}`) + retry
}
export function member(room:Room,id:string) {
  const m=room.members.find(m=>m.id===id)
  if (!m) throw Error('Participant unavailable.')
  return m
}

// Assemble only the material for this particular decision. Never send a peer's private
// notes, identities before release, unfinished ballots, or the owner's audit stream.
function brief(view:Room, seat:Member, stage:string, topic?:Topic) {
  const scope={goal:view.goal,outputs:view.outputs,you:describe(seat),guidance:view.entries.filter(e=>e.kind==='guide').slice(-3)}
  if(view.status==='inviting') return scope
  const submitted=submissions(view)
  const report=['draft','review','done'].includes(stage)
  const concerns=topic?submitted.filter(c=>topic.concerns.includes(c.id)):submitted
  const discussion=view.entries.filter(e=>e.kind==='say' && (!topic||e.topic===topic.id))
  return {
    ...scope, reportOnly:view.reportOnly, colleagues:view.members.map(describe), yourNotes:seat.notes,
    openings:view.members.map(m=>({by:m.id,text:m.opening,findings:report||!topic?m.dossier?.findings:undefined})),
    concerns,subject:topic,agenda:view.topics,
    settled:view.motions.flatMap((m,i)=>m.status==='approved'?[{decision:i+1,text:m.text}]:[]),
    proposals:view.motions.filter(m=>topic?m.topic===topic.id:report && ['approved','rejected'].includes(m.status)),
    notebook:view.notebook.slice(-30),discussion:discussion.slice(topic?-40:-20),
    report:report?view.draft:undefined,corrections:stage==='draft'?view.reviews:undefined,
  }
}

type Answer<T extends Verb> = Extract<Response,{type:T}>
type Options<T extends Verb> = { extra?:string; topic?:Topic; validate?:(value:Answer<T>,room:Room)=>void }

export class Contributions {
  readonly evidence:Evidence
  readonly floor:Floor
  readonly book:Library
  constructor(floor:Floor, book:Library) {
    this.floor=floor
    this.book=book
    this.evidence=new Evidence(floor.sources)
  }
  check(room?:Room) {
    this.floor.signal.throwIfAborted()
    room??=this.floor.get()
    this.floor.signal.throwIfAborted()
    if(room.deadline!==undefined && room.deadline<=Date.now()) throw Error('Time has expired.')
    if(!['inviting','live'].includes(room.status)) throw Error('Discussion paused.')
    return room
  }
  submit(id:string,action:SeatAction) {
    this.check()
    return this.floor.submit(id,action)
  }
  activity(agent:string,text:string,working:boolean) {
    this.check()
    this.check(this.floor.system({type:'log',agent,working,text}))
  }
  async pace() {
    const room=this.check()
    const ms=Math.min(3000,Math.max(0,(room.deadline??Infinity)-Date.now()))
    this.floor.system({type:'log',text:'Next follow-up at '+new Date(Date.now()+ms).toISOString()})
    if(this.floor.pace) await this.floor.pace(ms,this.floor.signal)
    else await delay(ms,undefined,{signal:this.floor.signal})
    this.check()
  }

  async ask<T extends Verb>(id:string, allowed:readonly T[], stage:string, options:Options<T>={}) {
    const {floor}=this
    const view=this.check(floor.view(id))
    const seat=member(view,id)
    const context=JSON.stringify(brief(view,seat,stage,options.topic))
    const task=stages.get(stage)
    if(!task) throw Error('Missing stage instructions.')
    let correction=''
    for(let trial=0;trial<2;trial++) {
      const choices=trial?allowed.filter(t=>t!=='look' && t!=='note'):allowed
      const prompt=[context,task,stage==='done'?stages.get(view.reportOnly?'stop':'volunteer'):'',
        options.extra,correction,
        'Return ONE JSON object. Use a literal type below and exactly the shown keys. No duplicate items. Evidence entries under 390 characters each. Keep answers under 1100 characters unless otherwise specified.',
        'Allowed: '+JSON.stringify(choices.map(t=>examples[t]))].filter(Boolean).join('\n')
      const prepared = stage === 'prepared'
      const direct = stage === 'ready-context'
      const progress = prepared || direct ? 'Presenting my completed research and agenda…' : working[allowed[0]]
      const meta = { label: turnLabel(stage, options.topic, trial) }
      this.activity(id,trial?'Correcting the reply format…':progress??'Preparing a reply…',true)
      const system = view.noResearch ? instructions : (view.status==='inviting'?independent:instructions)
      const result = prepared
        ? await floor.preparedOpening!(id, stages.get('prepared-system')!, prompt, floor.signal, meta)
        : await floor.group.ask(id, system, prompt, floor.signal, meta)
      this.check()
      if(result.effort!==seat.effort) throw Error('Unexpected thinking effort for '+seat.name+'.')
      let value:Answer<T>
      try {
        value=decode(result.text,choices)
        options.validate?.(value,view)
      } catch(error) {
        const problem=error instanceof Error?error.message:'Invalid format.'
        if(trial) throw new InvalidContribution(seat.name+' did not return a valid response: '+problem)
        correction=problem+' Correct that error. Use only a listed shape; never repeat an approved decision.'
        continue
      }
      if(prepared||direct||value.type==='ack'||value.type==='decline') floor.system({type:'log',text:[seat.name,seat.engine,result.model,result.effort].join(' · ')})
      return value
    }
    throw Error('Missing contribution.')
  }

  files(m:Member) {
    const sources=this.evidence.sources
    return sources?.prepared ? Array.from(sources.references?.keys() ?? []) : this.book.index([m.role,m.agenda,this.check().goal].join(' '))
  }
  catalogue(m:Member) {
    if (this.check().noResearch) return 'Use your existing conversation context and completed research directly. No new research or file lookup.'
    const files=this.files(m)
    if (this.evidence.sources?.prepared) {
      return 'Use the completed research. Only for a specific disputed or missing fact, look up records by ID (strings without record:) or name an exact reference in files with a precise focus. No new search. References: '+JSON.stringify(files)
    }
    return [files.length?'Project files: '+JSON.stringify(files)+'. Select 1–4 exact paths. To continue, set focus to lines 40-80 or line 12@780 for a character offset.':'No project files. Use files: [].',
      this.evidence.rows.size?'Use records to retrieve up to ten IDs as strings without the record: prefix.':'',
      this.check().web?'You may add search for a public concept.':'No external searches.'].join(' ')
  }
  async lookup(m:Member,request:Answer<'ack'|'look'>) {
    const {signal}=this.floor
    const available=this.files(m)
    const chosen=request.files.filter(file=>available.includes(file))
    const ids=request.records??[]
    const files=chosen.length || ids.length || this.evidence.sources?.prepared ? chosen : available.slice(0,3)
    const material=[this.evidence.material(ids,90000)]
    if(files.length) {
      this.activity(m.id,'Researching project files…',true)
      material.push(await this.book.read(files,request.focus,signal))
      this.activity(m.id,'Read: '+files.join(', '),false)
    }
    if(ids.length) this.activity(m.id,'Requested '+ids.length+' source records.',false)
    if(this.check().web && request.search) {
      this.activity(m.id,'Checking public sources…',true)
      const result=await this.book.search(request.search,signal).catch(()=>'No public result.')
      this.activity(m.id,result==='No public result.'?result:'Reviewed public results (unverified).',false)
      material.push('Unverified public results: '+result)
    }
    return material.join('\n')
  }
  save(id:string, finding:Omit<Answer<'note'>,'type'>) {
    if(!this.check().notebook.some(n=>n.label===finding.label && n.text===finding.text.trim())) this.submit(id,{...finding,type:'note'})
  }

  async research<T extends Exclude<Verb,'look'|'note'>>(id:string,verbs:readonly T[],stage:string,options:Options<T>={}) {
    const room=this.check()
    const seat=member(room,id)
    const canLook = !room.noResearch && (this.files(seat).length > 0 || this.evidence.rows.size > 0 || room.web)
    const intro=[this.catalogue(seat),options.extra]
    const visited=new Set<string>()
    const material:string[]=[]
    for(;;) {
      const choices:(T|'note'|'look')[]=canLook ? [...verbs,'look'] : [...verbs]
      if(room.status==='live') choices.push('note')
      const extra=[...intro,...material].join('\n')
      const answer=await this.ask(id,choices,stage,{topic:options.topic,extra,validate:(reply,view)=>{
        if(reply.type==='note'||reply.type==='look') {
          if(visited.has(JSON.stringify(reply))) throw Error('That material was already provided. Use it now.')
        } else options.validate?.(reply as Answer<T>,view)
      }})
      if(answer.type!=='look' && answer.type!=='note') return answer as Answer<T>
      visited.add(JSON.stringify(answer))
      const request:Response=answer
      if(request.type==='note') this.save(id,request)
      if(request.type==='look') material.push(await this.lookup(seat,request))
      if(material.join('').length>95000 || visited.size>=8) {
        return this.ask(id,verbs,stage,{...options,extra:[...intro,...material].join('\n')})
      }
    }
  }
}
