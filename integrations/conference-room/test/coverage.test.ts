import { expect, test } from 'bun:test'
import { Journal } from '../journal.ts'
import type { Room, Seat, SeatAction } from '../contract.ts'

export const panel: Seat[] = ['income','nature','mapping','career'].map(id => ({
  id, name:id, role:id, agenda:'Private assignment for ' + id, percent:0, project:'', engine:'claude', model:'opus', effort:'max',
}))
const brief = {title:'Options', goal:'Assess choices independently', web:false, isolated:true, reportOnly:true,
  project:'', minutes:180, invites:panel, outputs:['Which positions?', 'Which résumé edits?', 'What career direction?']}
const concern = (id:string) => ({question:'Check ' + id, position:'Hold ' + id, evidence:['record:2'], challenge:'What is missing?', change:'A new source'})
function fixture() {
  const store = new Journal(':memory:')
  const {id} = store.create(brief,panel)
  const read = () => store.get(id)
  const send = (by:string, action:SeatAction) => store.agent(id,by,action)
  for (const s of panel) {
    send(s.id,{type:'ack'})
    send(s.id,{type:'prepare',notes:'private-' + s.id})
    expect(() => send(s.id,{type:'ready', opening:'Just an opinion'})).toThrow()
    send(s.id,{type:'ready',opening:'Open ' + s.id,dossier:{findings:'Facts ' + s.id, concerns:[concern(s.id)]}})
  }
  const sealed = JSON.stringify(store.view(id,'nature'))
  expect(sealed).not.toMatch(/income|mapping|career"|Facts income|private-income/)
  for (const s of panel) send(s.id,{type:'join'})
  return {store,read,send}
}

test('all concerns and distinct required outcomes survive reconciliation; agendas and reviews gate closure', () => {
  const {store,read,send} = fixture()
  try {
    expect(read().members.map(m=>m.dossier?.concerns.length)).toEqual([1,1,1,1])
    const groups = [{title:'Everything', owner:'income', concerns:['G1','G2','G3','C1','C2','C3','C4']}]
    expect(() => send('income',{type:'organize',groups})).toThrow()
    expect(() => send('income',{type:'organize',groups:[{...groups[0],concerns:['G1','C1']}]})).toThrow()
    const separate = panel.map((s,i)=>({owner:s.id,title:s.role,concerns:[`C${i+1}`,...(i<3?[`G${i+1}`]:[])]}))
    send('mapping',{type:'organize',groups:separate})
    expect(() => send('nature',{type:'done',text:'Enough'})).toThrow()
    expect(() => send('mapping',{type:'draft',summary:'No.',body:'No.'})).toThrow()
    for (const s of panel) send(s.id,{type:'agenda',split:s.id==='income'?['C1']:[],add:s.id==='career'?[concern('cost')]:[]})
    expect(read().topics?.length).toBe(6)
    const settle = (topic:string) => {
      const result = send('income',{type:'propose',topic,text:'Choose '+topic,rationale:'Better supported',evidence:['record:2']})
      const m=result.motions.at(-1)!
      const opinion=send(m.challenger,{type:'say',text:'Amend timing',motion:m.id,objection:true}).entries.at(-1)!
      expect(()=>send('income',{type:'call',motion:m.id})).toThrow()
      send('income',{type:'say',text:'No change to the date.',motion:m.id,replyTo:opinion.id})
      expect(()=>send('income',{type:'call',motion:m.id})).toThrow()
      send(m.challenger,{type:'say',text:'Dissent stands.',motion:m.id,replyTo:opinion.id,objection:false})
      send('income',{type:'call',motion:m.id})
      for(const s of panel)send(s.id,{type:'vote',motion:m.id,yes:s.id!==m.challenger,reason:'Rationale for '+topic})
    }
    for (const t of read().topics!) settle(t.id)
    expect(read().topics?.every(t=>t.status==='decided')).toBe(true)
    expect(()=>send('income',{type:'done',text:'Now?'})).toThrow()
    send('mapping',{type:'draft',summary:'Hold the second option.',body:'## Why\n\n[Employer](https://example.org/open)'})
    const check = (s:Seat, approved=true) => send(s.id,{type:'review',text:'Accounted for my concerns',approved})
    for(const s of panel) check(s, s.id!=='nature')
    expect(()=>send('income',{type:'done',text:'Now?'})).toThrow()
    send('mapping',{type:'draft',summary:'Hold the first option.',body:'## Why\n\n[Employer](https://example.org/open)'})
    expect(read().reviews).toEqual([])
    for(const s of panel) check(s)
    expect(()=>send('income',{type:'done',text:'Resume.',next:{decision:1,step:'Start'}})).toThrow()
    for(const s of panel)send(s.id,{type:'done',text:'Reviewed.',next:null})
    const final:Room=read()
    expect(final.status).toBe('completed')
    expect(final.report).toContain('Hold the first option.')
    expect(final.report).toContain('https://example.org/open')
    expect(final.report).not.toMatch(/private-|Hold the second/)
    for(const m of final.motions) expect(final.report).toContain(m.text)
  } finally {store.close()}
})

test('isolated rooms do not read previous notebooks or leak findings back into future rooms', () => {
  const store = new Journal(':memory:')
  try {
    const create = (isolated:boolean) => store.create({...brief,project:'/folder',isolated},panel)
    const add = (r:Room) => store.system(r.id,{type:'verify',source:'code',text:'Secret from ' + r.id})
    const first = create(false)
    add(first)
    const isolated = create(true)
    expect(isolated.notebook).toEqual([])
    add(isolated)
    expect(create(false).notebook.map(n=>n.room)).toEqual([first.id])
  } finally {store.close()}
})
