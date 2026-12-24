import { expect, test } from 'bun:test'
import { decode } from '../protocol.ts'

test('participant responses are phase-specific; only the host decides identities, timing and authority', () => {
  expect(decode('```json\n{"type":"vote","yes":false,"reason":"missing benchmark"}\n```', ['vote'])).toEqual({type:'vote',yes:false,reason:'missing benchmark'})
  for (const action of [{ type:'cancel',confirm:true },{ type:'extend',minutes:100 },{ type:'verify',source:'web' },{ type:'vote',yes:'true',reason:'yes' },{ type:'vote',by:'someone',yes:true,reason:'yes' }, { type:'vote', yes:true,reason:'' }]) {
    expect(() => decode(JSON.stringify(action), ['vote'])).toThrow()
  }
  expect(() => decode('{"type":"vote","yes":true,"reason":"OK"}', ['done'])).toThrow()
  expect(() => decode('{"type":"opening","notes":"a","text":"b","label":"verified","source":"z"}', ['opening'])).toThrow()
})

test('a participant can volunteer only one bounded next step for itself, or choose to stop', () => {
  const done = (next: unknown) => decode(JSON.stringify({type:'done', text:'Conclusion.', next}), ['done'])
  const step = {decision:1, step:'Check my contrast test.'}
  expect(done(step).next).toEqual(step)
  expect(done(null).next).toBeNull()
  expect(done(undefined).next).toBeUndefined()
  for (const invalid of [{...step, id:'another'}, {...step, decision:0}, {...step, step:' '}, {...step, step:'x'.repeat(401)}, [step]]) {
    expect(() => done(invalid)).toThrow()
  }
})

test('an opening without an independent agenda and an incomplete dossier cannot pass as preparation', () => {
  const legacy = {type:'opening' as const,notes:'n',text:'t',source:'s'}
  for (const data of [legacy, {...legacy,findings:'f',concerns:[]}]) expect(()=>decode(JSON.stringify(data),['opening'])).toThrow()
  const concern = {question:'Eligibility?',position:'Hold',challenge:'Other route?',change:'Written terms',evidence:['record:12']}
  const response = {...legacy,findings:'f',concerns:[concern]}
  expect(decode(JSON.stringify(response),['opening'])).toEqual(response)
  expect(()=>decode(JSON.stringify({...response,inspected:100}),['opening'])).toThrow()
})

test('opening requires private notes and an evidence reference; proposals can evolve', () => {
  const reply = {type:'propose' as const,text:'Try a wider shot',rationale:'The sign is out of frame',evidence:['camera:6'],parents:['one']}
  expect(decode(JSON.stringify(reply), ['propose'])).toEqual(reply)
  expect(() => decode('{"type":"opening","notes":"n","text":"t"}', ['opening'])).toThrow()
})

test('format repairs name the failing rule without echoing private fields or ballot content', () => {
  const idea = { type:'propose',text:'Draft',rationale:'Check',evidence:['one','one'] }
  expect(() => decode(JSON.stringify(idea), ['propose','look','note'])).toThrow(/evidence.*duplicate/i)
  expect(() => decode(JSON.stringify({...idea,evidence:['x'.repeat(401)]}), ['propose'])).toThrow(/evidence.*400/)
  try { decode(JSON.stringify({type:'vote',yes:true,reason:'private reason','private key':'never echo'}),['vote']) }
  catch (e) {
    expect(String(e)).not.toMatch(/private|never echo/)
    expect(String(e)).toMatch(/extra|unexpected/i)
    return
  }
  throw Error('Unexpected field was not rejected')
})

test('a reply can save a concise attributed finding, never verification or private metadata', () => {
  const finding = {label:'promising', text:'Shape remains readable.', source:'guide:2'} as const
  const reply = {type:'say',text:'Consider a triangle.',finding} as const
  expect(decode(JSON.stringify(reply), ['say'])).toEqual(reply)
  for (const extra of [{label:'verified'}, {source:''}, {by:'system'}, {text:'x'.repeat(401)}]) {
    expect(() => decode(JSON.stringify({...reply,finding:{...finding,...extra}}), ['say'])).toThrow()
  }
})
