import { expect, test } from 'bun:test'
import type { RestrictedMember } from '#host/integration-contract.ts'
import type { Seat, Room } from '../contract.ts'
import { facilitate, type Floor } from '../facilitator.ts'
import { Library } from '../research.ts'
import { Journal } from '../journal.ts'

const seats: (Seat & RestrictedMember)[] = ['cost','nature','maps','training'].map(id=>({
  id, name:'agent-'+id, role:'private-role-'+id, agenda:'assignment-'+id, percent:0, project:'', engine:'claude', model:'opus', effort:'max',
}))
const source = {reference:'Résumé reference: practical experience',origin:'Owner-granted read-only DB',records:Array.from({length:106},(_,i)=>({
  id:String(i+1), text:'Record '+(i+1)+' https://example.org/jobs/'+(i+1)+' '+'T'.repeat(900)
}))}
const concern = (id:string) => ({question:'What about '+id+'?',position:'Prefer '+id,evidence:['record:1'],challenge:'What would change?',change:'Terms confirmed'})
const panel = (record: (by:string, phase:string, prompt:string, room:Room)=>object, prepared = false) => {
  const store = new Journal(':memory:')
  const {id} = store.create({title:'Directions',goal:'Compare records, wording and plans',outputs:['Compare', 'Wording','Plans'],web:false,
    invites:seats,minutes:180,project:'',isolated:true,reportOnly:true,requireSources:true,prepared},seats)
  const floor: Floor = {
    get:()=>store.get(id),view:by=>store.view(id,by),submit:(by,action)=>store.agent(id,by,action),system:action=>store.system(id,action),
    signal:new AbortController().signal,library:Library.open('',false),sources:source,pace:async()=>{},
    group:{members:seats,compact:async()=>{},release:async()=>{},ask:async (by,system,prompt) => {
      const phase=JSON.parse(prompt.split('Allowed: ').at(-1)!)[0].type
      if (['ack','screen','opening'].includes(phase)) {
        for (const s of seats) if (s.id!==by) expect(system+prompt).not.toContain(s.role)
        expect(system+prompt).not.toMatch(/colleagues|conference|private-notes|sealed-result/i)
      }
      expect(store.get(id).entries.at(-1)?.kind).toBe('log')
      return {text:JSON.stringify(record(by,phase,prompt,store.get(id))),model:'claude-opus-5-6',effort:'max'}
    }},
  }
  return {floor,close:()=>store.close()}
}

test('four completed replies go straight to genuine openings, with no file lookup or repeat screening of the 106 records', async () => {
  const calls: string[] = []
  const {floor,close} = panel((_by, phase, _prompt, room) => {
    calls.push(phase)
    if (phase==='organize') expect(room.members.every(m => m.status==='joined')).toBe(true)
    throw Error('End at the debate')
  }, true)
  const original = await floor.library
  original.index = () => { throw Error('Unexpected file index') }
  floor.preparedOpening = async (by, system, prompt) => {
    expect(system+prompt).not.toContain('Source records:')
    expect(prompt).toContain('assignment-'+by)
    for (const s of seats) if(s.id!==by) expect(prompt).not.toContain(s.agenda)
    calls.push('opening:'+by)
    const answer = {type:'opening',text:'Position '+by,notes:'private '+by,source:'record:1',findings:'Results '+by,concerns:[concern(by)]}
    return {text:JSON.stringify(answer),model:'claude-opus-5-6',effort:'max'}
  }
  try {
    await expect(facilitate(floor)).rejects.toThrow('End at the debate')
    expect(calls).toEqual([...seats.map(s=>'opening:'+s.id),'organize'])
    const room=floor.get()
    expect(room.members.every(m=>m.status==='joined' && m.dossier?.inspected===undefined)).toBe(true)
    for(const s of seats) expect(room.entries.filter(e=>e.by===s.id).map(e=>e.kind)).toEqual(['ack','prepare','ready','join'])
    expect(room.notebook.some(n=>n.source==='record:1')).toBe(true)
    expect(room.prepared).toBe(true)
  } finally {close()}
})

test('prepared discussion can check one disputed record without discovery or the whole data set', async () => {
  const {Contributions}=await import('../contributions.ts')
  const {floor,close}=panel(()=>{throw Error('Unexpected call')}, true)
  let asks = 0
  const book = await floor.library
  book.index = () => { throw Error('Unexpected discovery') }
  floor.sources = { ...source, prepared:seats.map(({id})=>({id,turn:1,sha256:'a'.repeat(64)})) }
  floor.group.ask = async (_id,_system,prompt) => {
    const answer = ++asks === 1 ? {type:'look',files:[],records:['86'],focus:'location'} : {type:'say',text:'Location checked.'}
    if(asks===2) {
      expect(prompt).toContain('Record 86 https:')
      expect(prompt).not.toContain('Record 85 https:')
    }
    return {text:JSON.stringify(answer),model:'claude-opus-5-6',effort:'max'}
  }
  try {
    const c = new Contributions(floor,book)
    expect(c.evidence.pages).toHaveLength(0)
    await c.research('maps',['say'],'discuss')
    expect(asks).toBe(2)
  } finally {close()}
})

test('106 full records per independent seat; four specialists own separate topics, pursue objections, correct and review the same final brief', async () => {
  const inspected = new Map<string,string[]>()
  let correction=true, drafts=0, replies=0, screeningRepair=true
  const {floor,close}=panel((by,phase,prompt,r) => {
    if(phase==='ack')return {type:'ack',files:[],focus:'look'}
    if(phase==='screen'){
      expect(prompt).toContain('practical experience')
      const ids=[...prompt.matchAll(/Record (\d+) https:/g)].map(m=>m[1])
      if(screeningRepair){screeningRepair=false;return {type:'screen',picks:[],hold:[],pass:[],summary:'premature'}}
      expect(ids.length).toBeGreaterThan(0)
      inspected.set(by,[...inspected.get(by)??[],...ids])
      return {type:'screen',picks:ids.slice(0,1),hold:[],pass:ids.slice(1),summary:'Consider pay and location.'}
    }
    if(phase==='opening'){
      expect(prompt).toContain('Consider pay and location.')
      return {type:'opening',text:'sealed-result '+by,notes:'private-notes '+by,source:'record:1',findings:'Investigated '+by,concerns:[concern(by)]}
    }
    expect(r.members.every(s=>s.status==='joined')).toBe(true)
    for (const s of seats) if (s.id!==by) expect(prompt).not.toContain('private-notes '+s.id)
    if(phase==='organize')return {type:'organize',groups:seats.map((s,i)=>({owner:s.id,title:s.id,concerns:['C'+(i+1),...i<3?['G'+(i+1)]:[]]}))}
    if(phase==='agenda') return {type:'agenda',split:[],add:[]}
    const m=r.motions.at(-1)
    if(phase==='propose')return {type:'propose',text:'Choose '+by,rationale:'Source fit',evidence:['record:1']}
    if(phase==='say'){
      if (m?.author===by) {
        replies++
        if (m.topic==='T1' && m.version<3) return {type:'propose',text:'Revised cost '+m.version,rationale:'Evidence '+m.version,evidence:['record:1']}
        return {type:'say',text:'Confirmed this exact wording.'}
      }
      if (m?.challenger===by && m.topic==='T1' && !r.entries.some(e=>e.by===by&&e.motion===m.id&&e.objection)) return {type:'say',text:'Correct the timing',objection:true}
      return {type:'say',text:'Precise enough to vote.',objection:false}
    }
    if(phase==='vote')return {type:'vote',yes:by!=='maps',reason:'Evidence differs.'}
    if(phase==='draft'){
      drafts++
      if(drafts===2)expect(prompt).toContain('missing link')
      return {type:'draft',summary:'Best fit first.',body:'## Choices\n\n[Employer](https://example.org/jobs/1)\n\nRevision '+drafts}
    }
    if(phase==='review'){
      if(correction && by==='training'){correction=false;return {type:'review',approved:false,text:'missing link'}}
      return {type:'review',approved:true,text:'Verified against my concerns.'}
    }
    if(phase==='done') return {type:'done',text:'All addressed.',next:null}
    throw Error(phase)
  })
  try {
    await facilitate(floor)
    const final=floor.get()
    for(const s of seats) expect(inspected.get(s.id)).toEqual(source.records.map(r=>r.id))
    expect(final.members.map(m=>m.dossier?.inspected)).toEqual([106,106,106,106])
    expect(final.motions.filter(m=>m.status==='approved').map(m=>m.author)).toEqual(seats.map(s=>s.id))
    expect(final.motions.filter(m=>m.status==='superseded')).toHaveLength(2)
    expect(replies).toBeGreaterThan(1)
    expect(final.status).toBe('completed')
    expect(final.report).toContain('Revision 2')
    expect(final.report).toContain('Minority positions')
    expect(final.report).toContain('Revised cost 2')
    expect(final.report).not.toMatch(/private-notes|Revision 1|Revised cost 1/)
    expect(final.reviews).toHaveLength(4)
  } finally {close()}
})

test('source credentials and a fictitious primary link cannot pass a substantive review',async()=>{
  const {Evidence}=await import('../evidence-review.ts')
  const evidence=new Evidence(source)
  expect(()=>evidence.checkLinks('[Employer](https://example.org/invented)')).toThrow()
  expect(()=>evidence.checkLinks('[Employer](https://user:secret@example.org/jobs/1)')).toThrow()
  expect(()=>evidence.checkLinks('[Employer](https://example.org/jobs/10)')).not.toThrow()
  expect(()=>evidence.checkLinks('[Employer](https://example.org/jobs/1)')).not.toThrow()
  expect(()=>evidence.checkLinks('[Employer](https://example.org/jobs/109)')).toThrow()
})

test('an incomplete record pass never leads to an opening, much less a joined seat', async()=>{
  const {floor,close}=panel((_by,p)=>p==='ack'?{type:'ack',files:[],focus:'look'}:{type:'screen',picks:['1'],hold:[],pass:[],summary:'Not complete'})
  try {
    await expect(facilitate(floor)).rejects.toThrow()
    expect(floor.get().members.every(m=>!m.opening)).toBe(true)
  }finally{close()}
})

test('existing-context noResearch conference skips screening and look loops, uses one consistent system prompt, passes readable turn labels, and decides multiple topics with dissent', async () => {
  const store = new Journal(':memory:')
  const readySeats: (Seat & RestrictedMember)[] = seats.map(s => ({ ...s, turns: 2 }))
  const { id } = store.create({
    title: 'Maria career', goal: 'Pick best positions, resume updates, and career plan',
    outputs: ['Best positions', 'Resume updates', 'Career plan'],
    web: false, invites: readySeats, minutes: 180, project: '', reportOnly: true, noResearch: true,
  }, readySeats)
  const systems = new Set<string>()
  const labels: string[] = []
  const allowedVerbs: string[][] = []
  const floor: Floor = {
    get: () => store.get(id), view: by => store.view(id, by),
    submit: (by, action) => store.agent(id, by, action), system: action => store.system(id, action),
    signal: new AbortController().signal, library: Promise.resolve(Library.snapshot(new Map())), pace: async () => {},
    group: {
      members: readySeats, compact: async () => {}, release: async () => {},
      ask: async (by, system, prompt, _signal, meta) => {
        systems.add(system)
        labels.push(meta?.label ?? '')
        const allowed = (JSON.parse(prompt.split('Allowed: ').at(-1)!) as { type: string }[]).map(x => x.type)
        allowedVerbs.push(allowed)
        expect(allowed).not.toContain('look')
        expect(allowed).not.toContain('screen')
        const phase = allowed[0]!
        const r = store.get(id)
        if (phase === 'opening') {
          return { text: JSON.stringify({ type: 'opening', text: 'Firm stance ' + by, notes: 'notes ' + by, source: 'unverified', findings: 'Evidence ' + by, concerns: [concern(by)] }), model: 'claude-code/claude-opus-5-6', effort: 'max' }
        }
        if (phase === 'organize') {
          return { text: JSON.stringify({ type: 'organize', groups: readySeats.map((s, i) => ({ owner: s.id, title: 'Topic ' + (i + 1), concerns: ['C' + (i + 1), ...(i < 3 ? ['G' + (i + 1)] : [])] })) }), model: 'claude-code/claude-opus-5-6', effort: 'max' }
        }
        if (phase === 'agenda') return { text: JSON.stringify({ type: 'agenda', split: [], add: [] }), model: 'claude-code/claude-opus-5-6', effort: 'max' }
        if (phase === 'propose') return { text: JSON.stringify({ type: 'propose', text: 'Decision by ' + by, rationale: 'Defended from research', evidence: ['record:1'] }), model: 'claude-code/claude-opus-5-6', effort: 'max' }
        const m = r.motions.at(-1)
        if (phase === 'say') {
          if (m?.author === by) return { text: JSON.stringify({ type: 'say', text: 'Standing firm on wording.' }), model: 'claude-code/claude-opus-5-6', effort: 'max' }
          if (m?.challenger === by && !r.entries.some(e => e.by === by && e.motion === m.id && e.objection)) {
            return { text: JSON.stringify({ type: 'say', text: 'Strong challenge from ' + by, objection: true }), model: 'claude-code/claude-opus-5-6', effort: 'max' }
          }
          return { text: JSON.stringify({ type: 'say', text: 'Ready to vote with my dissent.', objection: false }), model: 'claude-code/claude-opus-5-6', effort: 'max' }
        }
        if (phase === 'vote') return { text: JSON.stringify({ type: 'vote', yes: by !== 'maps', reason: by === 'maps' ? 'Dissenting from GIS perspective' : 'Supported' }), model: 'claude-code/claude-opus-5-6', effort: 'max' }
        if (phase === 'draft') return { text: JSON.stringify({ type: 'draft', summary: 'Four topics settled.', body: '## Plan\n\nAll outcomes addressed.' }), model: 'claude-code/claude-opus-5-6', effort: 'max' }
        if (phase === 'review') return { text: JSON.stringify({ type: 'review', approved: true, text: 'Verified.' }), model: 'claude-code/claude-opus-5-6', effort: 'max' }
        if (phase === 'done') return { text: JSON.stringify({ type: 'done', text: 'Complete.', next: null }), model: 'claude-code/claude-opus-5-6', effort: 'max' }
        throw Error('Unexpected phase ' + phase)
      },
    },
  }
  try {
    await facilitate(floor)
    const final = store.get(id)
    expect(final.noResearch).toBe(true)
    expect(final.status).toBe('completed')
    expect(final.topics?.length).toBe(4)
    expect(final.motions.filter(m => m.status === 'approved')).toHaveLength(4)
    expect(systems.size).toBe(1) // single stable system prompt for high prompt-cache hit rate
    expect(labels.every(l => l.length > 0)).toBe(true)
    expect(labels.slice(0, 4)).toEqual(Array(4).fill('Opening position & proposed agenda'))
    expect(final.report).toContain('Minority positions')
  } finally { store.close() }
})
