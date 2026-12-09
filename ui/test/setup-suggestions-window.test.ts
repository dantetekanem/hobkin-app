import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseSetupSuggestionsArgs } from '../../packages/hobkin/src/cli/setup-suggestions-contract.mjs'
import { openSetupSuggestions } from '../src/app/setup-suggestions-window.ts'
import { createUiDrive, type UiDriveObservation } from '../src/app/ui-drive.ts'
import { parseUiDrive } from '../../packages/hobkin/src/cli/ui-drive.mjs'
import { isUiDriveAction, isUiDriveView } from '#shared/protocol/ui-drive.ts'
import { bindSuggestionEdit, bindSuggestionOffer, suggestionAnswerFor } from '../src/features/onboarding/suggestions-offer.ts'
import { changeCard, type Card, type CardChanges } from '../src/features/onboarding/cards.ts'

function fixture() {
  let clicks=0, focus:unknown, active=true, effects=0
  const obs:UiDriveObservation={screen:'home',owner:null,visible:true,focus:null,overlay:'setup',overlayStack:['setup'],selection:null,controls:[]}
  function mark(dataset:Record<string,string>={},click=()=>{}) {
    const node={dataset,isConnected:true,matches:()=>false,closest:()=>node,click,focus:()=>{focus=node},getAttribute:(attr:string)=>dataset[attr.replace(/^data-/,'').replace(/-([a-z])/g,(_,letter:string)=>letter.toUpperCase())]??null}
    return node
  }
  function card(key:string) {
    const [id,version]=key.split('@')
    const base=mark({suggestionCard:key,suggestionTitle:'Same label',suggestionCadence:'daily',suggestionExclusions:'none',suggestionEditing:'false',suggestionRefused:'false'})
    const keep=mark({cardButton:'keep'},()=>{clicks++;if(key==='third@1')base.dataset.suggestionRefused='true';else base.dataset.mark='kept'})
    const drop=mark({cardButton:'drop'},()=>{clicks++;base.dataset.mark='dropped'})
    const change=mark({cardButton:'change'},()=>{clicks++;base.dataset.suggestionEditing='false'})
    const node={...base, querySelectorAll:()=>[keep,drop,change]}
    const template:Card={id:id!,version:Number(version),title:'Same label',source:'hobkin',summary:'fixture',needs:[],recurrence:'daily',tells:null,skips:'none',gives:[],closes:null,private:false,asks:id==='second'?'What should this routine remember?':null,effort:'low'}
    let changes:CardChanges=template.asks?{answer:'pre-existing local answer'}:{}
    const bind=()=>bindSuggestionEdit(node as unknown as HTMLElement,template,changes,edit=>{
      const saved=changeCard({marks:{},changes:{[template.id]:changes}},template,edit)
      changes=saved.changes[template.id]??{}
      base.dataset.suggestionCadence=changes.recurrence??template.recurrence
      base.dataset.suggestionExclusions=changes.skips??template.skips??''
      bind()
    })
    bind()
    return node
  }
  const a=card('first@1'), b=card('second@1'), c=card('third@1')
  let cards=[a,b]
  const more=mark({suggestionsAction:'more'},()=>{clicks++;cards.push(c);group.dataset.suggestionsMore='true'})
  const done=mark({suggestionsAction:'done'},()=>{effects++})
  const group={...mark({setupSuggestions:'code',suggestionsMore:'false'}),querySelectorAll:(selector:string)=>selector==='[data-suggestion-card]'?cards:[more,done]}
  bindSuggestionOffer(group as unknown as HTMLElement,{goal:'code',starters:[],more:[]})
  const root={...mark({setupReady:'true',setupStep:'cards-code',setupAsk:'cards'}),querySelectorAll:()=>[group]}
  const page={querySelectorAll:()=>[root],get activeElement(){return focus}} as unknown as Document
  const run=(...words:string[])=>{const parsed=parseSetupSuggestionsArgs(words);assert.ok(parsed);return openSetupSuggestions(parsed.action,obs,page,()=>true,()=>active)}
  return {a,b,c,root,obs,page,run,revoke:()=>{active=false},replace:()=>{cards=[a,card('second@2')];bindSuggestionOffer(group as unknown as HTMLElement,{goal:'code',starters:[],more:[]})},counts:()=>({clicks,effects})}
}

test('mounted card receipts distinguish exact duplicate labels, draft edits, refusal and native Done handoff',()=>{
  const f=fixture(), run=(...words:string[])=>f.run('--step','routines',...words)?.(f.obs)
  const inspected=run();assert.ok(inspected?.step==='routines');assert.deepEqual(inspected.cards.map(({key,title})=>[key,title]),[['first@1','Same label'],['second@1','Same label']])
  assert.equal(run('--card','second@1','--focus')?.status,'focused')
  assert.equal(run('--card','second@1','--keep')?.status,'draft');assert.equal(f.a.dataset.mark,undefined);assert.equal(f.b.dataset.mark,'kept')
  assert.equal(run('--card','second@1','--edit','--cadence','weekly','--exclusions','')?.status,'draft');assert.equal(f.b.dataset.suggestionCadence,'weekly');assert.equal(f.b.dataset.suggestionExclusions,'');assert.equal(suggestionAnswerFor(f.b as unknown as HTMLElement),'pre-existing local answer')
  assert.equal(run('--card','third@1','--keep'),undefined)
  assert.equal(run('--more')?.status,'inspected');assert.equal(run('--card','third@1','--keep')?.status,'refused');assert.equal(f.c.dataset.mark,undefined)
  assert.equal(run('--card','first@1','--drop')?.status,'draft')
  f.a.dataset.suggestionEditing='true';assert.equal(run('--done'),undefined);assert.equal(run('--card','first@1','--cancel')?.status,'draft')
  assert.equal(run('--done')?.status,'awaiting-human');assert.equal(f.counts().effects,0)
})

test('replacement, revocation and wrong story step never attest stale cards or invoke votes',()=>{
  const f=fixture();const pending=f.run('--step','routines','--card','second@1','--keep');assert.ok(pending);f.replace();assert.equal(pending(f.obs),undefined)
  assert.equal(f.run('--step','usage'),undefined)
  for(const step of ['first-run','usage','tour']){
    f.root.dataset.setupStep=step;if(step==='tour')delete f.root.dataset.setupAsk;else f.root.dataset.setupAsk='choice';assert.equal(f.run('--step',step)?.(f.obs)?.status,'awaiting-human')
  }
  f.revoke();assert.equal(f.run('--step','tour'),undefined);assert.equal(f.counts().effects,0)
})

test('public CLI parser reaches admitted suggestions dispatch with a draft receipt, never a saved routine',async t=>{
  const f=fixture();let clock=0
  const drive=createUiDrive({observe:()=>f.obs,currentScreen:()=> 'home',navigate:()=>assert.fail('No navigation'),subscribeView:()=>()=>{},now:()=>clock,wait:async()=>{clock+=1000},setupSuggestions:(a,b,mayAct)=>openSetupSuggestions(a,b,f.page,()=>true,mayAct)})
  t.after(()=>drive.dispose())
  const action= parseUiDrive('open',['setup','--step','routines','--card','second@1','--keep','--json'])
  assert.ok('action' in action);assert.ok(isUiDriveAction(action.action))
  const result=await drive.run(action.action);assert.ok(result.ok);assert.ok(isUiDriveView(result.view));assert.equal(result.view.setupSuggestions?.status,'draft');assert.equal(f.b.dataset.mark,'kept');assert.equal(f.counts().effects,0)
  const done=parseUiDrive('open',['setup','--step','routines','--done']);assert.ok('action' in done)
  const handoff=await drive.run(done.action);assert.ok(handoff.ok);assert.equal(handoff.view.setupSuggestions?.status,'awaiting-human');assert.equal(f.counts().effects,0)
})

test('public local-draft answer edits target one versioned duplicate title and expose no answer or side effect',async t=>{
  const f=fixture();let clock=0
  const drive=createUiDrive({observe:()=>f.obs,currentScreen:()=> 'home',navigate:()=>assert.fail('No navigation'),subscribeView:()=>()=>{},now:()=>clock,wait:async()=>{clock+=1000},setupSuggestions:(a,b,mayAct)=>openSetupSuggestions(a,b,f.page,()=>true,mayAct)})
  t.after(()=>drive.dispose())
  const answer='only in this local draft, never in the receipt'
  const parsed=parseUiDrive('open',['setup','--step','routines','--card','second@1','--edit','--answer',answer,'--json'])
  assert.ok('action' in parsed);assert.ok(isUiDriveAction(parsed.action))
  const result=await drive.run(parsed.action)
  assert.ok(result.ok);assert.ok(isUiDriveView(result.view))
  const receipt=result.view.setupSuggestions
  assert.equal(receipt?.status,'draft');assert.equal(receipt?.answerEdited,true)
  assert.deepEqual(receipt?.cards.map(({key,title})=>[key,title]),[['first@1','Same label'],['second@1','Same label']])
  assert.equal(Object.hasOwn(receipt??{},'answer'),false);assert.equal(suggestionAnswerFor(f.b as unknown as HTMLElement),answer)
  assert.deepEqual(Object.keys(f.b.dataset).filter(key=>key.toLowerCase().includes('answer')),[]);assert.doesNotMatch(JSON.stringify(result),new RegExp(answer))
  assert.deepEqual(f.counts(),{clicks:0,effects:0},'editing did not click Keep, Drop or Done; no handoff or other action ran')

  const unsupported=parseUiDrive('open',['setup','--step','routines','--card','first@1','--edit','--answer','not offered'])
  assert.ok('action' in unsupported)
  assert.equal((await drive.run(unsupported.action)).ok,false,'a template with no question has no answer field')
  assert.equal(suggestionAnswerFor(f.a as unknown as HTMLElement),undefined)
  assert.equal(f.counts().effects,0)

  const oldVersion=parseUiDrive('open',['setup','--step','routines','--card','second@1','--edit','--answer','stale answer'])
  assert.ok('action' in oldVersion)
  f.replace()
  assert.equal((await drive.run(oldVersion.action)).ok,false,'a formerly mounted template version cannot bind to its replacement')
  const refreshed=parseUiDrive('open',['setup','--step','routines'])
  assert.ok('action' in refreshed)
  const current=await drive.run(refreshed.action)
  assert.ok(current.ok)
  if(current.view.setupSuggestions?.step!=='routines')assert.fail('expected the current routines draft receipt')
  assert.deepEqual(current.view.setupSuggestions.cards.map(({key})=>key),['first@1','second@2'])
  assert.deepEqual(f.counts(),{clicks:0,effects:0},'answer edits never submit, consent, run, install, or call a model')
})
