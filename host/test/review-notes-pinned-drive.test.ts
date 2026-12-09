import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {test} from 'node:test'
import type {Review,ReviewFileContents} from '#shared/review/types.ts'
import {bindNoteDraft,foldNotes,type Note} from '#shared/review/notes.ts'
import {runCommand} from '../src/commands.ts'
import {reviewHandlers} from '../src/review/seat.ts'
import {Reviews} from '../src/review/reviews.ts'
import {reviewStore} from '../src/review/store.ts'
import {type ReviewSource} from '../src/review/sources.ts'
import {temporaryDirectory} from './support.ts'

const sample=JSON.parse(readFileSync(new URL('../../ui/src/features/review/sample/review.json',import.meta.url),'utf8')) as Review
const files=JSON.parse(readFileSync(new URL('../../ui/src/features/review/sample/files.json',import.meta.url),'utf8')) as ReviewFileContents[]
const target={kind:'pull' as const,owner:'fixture',repo:'notes',number:31}
const id='pr:fixture/notes/31'
const review:Review={...sample,id,change:{...sample.change,project:'fixture/notes',item:'#31'}}
const replacement:Review={...review,snapshot:'b'.repeat(64)}
test('native window note save pins exact head, snapshot, layer and bound draft at the real store',async t=>{
  const home=temporaryDirectory(t),store=reviewStore(home);store.write(target,review,files)
  let external=0
  const refuse=async()=>{external++;throw Error('No external operation')}
  const fake={head:refuse,capture:refuse,readHead:refuse} as unknown as ReviewSource
  const reviews=new Reviews({store,sources:{change:fake,pull:fake},work:()=>({workAction:refuse}),card:()=>null})
  t.after(()=>reviews.close())
  const window=reviewHandlers(reviews),agent=reviewHandlers(reviews,'hobkin')
  const pin={id,exactHead:review.change.head,snapshot:review.snapshot,layer:review.change.item}
  const note:Note={id:'n1',step:review.story[0]!.id,target:{kind:'step'},intent:'comment',text:'Keep locally',author:'user',at:1}
  const draft={intent:'question' as const,text:'Keep draft',binding:bindNoteDraft(review,note)}
  const action={...pin,entries:[{op:'put',note}],draft}
  assert.equal((await runCommand(window,'review.notes',{id,entries:[],draft:null})).ok,false)
  assert.equal((await runCommand(agent,'review.notes',action)).ok,false)
  assert.equal((await runCommand(window,'review.notes',{...action,draft:{intent:'question',text:'unbound'}})).ok,false)
  assert.equal((await runCommand(window,'review.notes',action)).ok,true)
  const saved=store.notes(target);assert.deepEqual(saved.draft,draft);assert.equal(foldNotes(saved.entries)[0]?.text,'Keep locally')
  const detached:Note={...note,id:'old-detached',step:'old-story',text:'Historical detached note'}
  store.saveNotes(target,{...saved,entries:[...saved.entries,{op:'put',note:detached}]})
  const before=store.notes(target)
  store.write(target,replacement,files)
  assert.equal((await runCommand(window,'review.notes',{...action,entries:[{op:'put',note:{...note,text:'stale words'}}]})).ok,false)
  assert.deepEqual(store.notes(target),before)
  assert.equal((await runCommand(window,'review.notes',{...action,snapshot:replacement.snapshot,draft})).ok,false)
  const fresh={...action,snapshot:replacement.snapshot,entries:[{op:'put',note},{op:'put',note:{...note,text:'Current local words'}}],draft:{...draft,binding:bindNoteDraft(replacement,note)}}
  assert.equal((await runCommand(window,'review.notes',fresh)).ok,true)
  const persisted=store.notes(target);assert.equal(foldNotes(persisted.entries)[0]?.text,'Current local words');assert.equal(Object.keys(persisted.drafts??{}).length,2)
  assert.equal((await runCommand(window,'review.notes',{...fresh,layer:'#wrong'})).ok,false)
  assert.equal((await runCommand(window,'review.notes',{...fresh,entries:[{op:'put',note},{op:'remove',id:note.id}]})).ok,false)
  assert.deepEqual(store.notes(target),persisted)
  const exactCurrent={...note,text:'Current local words'}
  assert.equal((await runCommand(window,'review.notes',{...fresh,draft:null,entries:[{op:'put',note:exactCurrent},{op:'remove',id:note.id}]})).ok,true)
  assert.deepEqual(foldNotes(store.notes(target).entries),[detached]);assert.equal(Object.keys(store.notes(target).drafts??{}).length,1)
  assert.equal(external,0)
})
