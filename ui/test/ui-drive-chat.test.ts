import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { DEV_UI_ORIGIN } from '../../host/src/access.ts'
import { afterTest, Client, hostFor, temporaryDirectory } from '../../host/test/support.ts'
import { HostConnection, type SocketLike } from '../src/lib/host/connection.ts'
import { applyHostMessage, applyLink, initialHostState, isLive } from '../src/lib/host/state.ts'
import { mountedPage } from './mounted-page-fixture.ts'
import type { SlashCommand } from '#shared/protocol/slash.ts'
import type { HobkinSummary } from '#shared/protocol/hobkins.ts'
import type { ChatWindowReceipt } from 'hobkin/src/cli/chat-window-contract.mjs'

const cli=fileURLToPath(new URL('../../packages/hobkin/src/cli/main.mjs',import.meta.url))
const MAIN='main:main', ONE='durable:abcdef01', TWO='durable:abcdef02', JOB='job:fixture-job'

// It runs the real CLI again and again, one after another, and nearly all of its time is those runs. On a busy Mac they take
// longer than 40 seconds, so it has the time CI gives a test.
test('real CLI edits only the mounted unsent composer, retains and restores drafts, completes slash without execution, and observes attachment failure', {timeout:120000}, async t=>{
  const home=temporaryDirectory(t);let dispatches=0
  const host=await hostFor(t,{root:home,keychain:false,integrationFolder:[],scripted:{reply:()=>{dispatches++;return {text:'unexpected'}}}})
  const client=await Client.connect(host);afterTest(t,()=>client.close());await client.live()
  const before=client.view.messages.slice(), turns=client.view.turns.slice()
  const page=mountedPage(),priorObserver=Object.getOwnPropertyDescriptor(globalThis,'MutationObserver'),priorLocation=Object.getOwnPropertyDescriptor(globalThis,'location')
  if(!priorLocation)Object.defineProperty(globalThis,'location',{configurable:true,value:{search:''}})
  Object.defineProperty(globalThis,'MutationObserver',{configurable:true,value:page.Observer})
  const {createMountedUiDrive}=await import('../src/app/ui-drive-window.ts')
  const {selectionComments}=await import('../src/app/chat-window.ts')
  const {useView}=await import('../src/app/view-store.ts')
  const {useSetup}=await import('../src/features/onboarding/store.ts'),{useTour}=await import('../src/features/tour/store.ts'),{useVoice}=await import('../src/features/voice/store.ts')
  const {hostStore}=await import('../src/lib/host/client.ts'),{useChat}=await import('../src/features/chat/chat-store.ts')
  const {emptyDraft}=await import('../src/features/chat/draft.ts'),{slashList,closedSlash}=await import('../src/features/chat/slash.ts')
  const {agentDraftOf,changeAgentDraft}=await import('../src/features/work/use-agent-draft.ts'),{useAgentPrompt}=await import('../src/features/chat/prompt-target.ts')
  const {useQuotes,addQuote}=await import('../src/features/selection/quotes.ts'),{useReportReply}=await import('../src/features/reports/reply.ts')
  const old=[useView.getState(),useSetup.getState(),useTour.getState(),useVoice.getState(),hostStore.getState(),useChat.getState(),useAgentPrompt.getState(),useQuotes.getState(),useReportReply.getState()] as const
  useView.setState({screen:'home',veil:null,spotlight:false,trail:[]});useSetup.setState({open:false});useTour.setState({open:false});useVoice.setState({open:false})
  useChat.setState({draft:emptyDraft,slash:closedSlash,problem:null});useAgentPrompt.setState({agent:null});useQuotes.setState({byTarget:{}});useReportReply.getState().clear()
  afterTest(t,()=>{useView.setState(old[0]);useSetup.setState(old[1]);useTour.setState(old[2]);useVoice.setState(old[3]);hostStore.setState(old[4],true);useChat.setState(old[5],true);useAgentPrompt.setState(old[6],true);useQuotes.setState(old[7],true);useReportReply.setState(old[8],true);changeAgentDraft('hobkin:abcdef01','');changeAgentDraft('hobkin:abcdef02','');changeAgentDraft('fixture-job','');if(priorObserver)Object.defineProperty(globalThis,'MutationObserver',priorObserver);else Reflect.deleteProperty(globalThis,'MutationObserver');if(!priorLocation)Reflect.deleteProperty(globalThis,'location')})
  const main=page.mark('main-input','textbox',{'data-chat-draft-target':MAIN,'data-chat-draft-writable':'true'})
  const first=page.mark('first-input','textbox',{'data-chat-draft-target':ONE,'data-chat-draft-writable':'true'})
  const second=page.mark('second-input','textbox',{'data-chat-draft-target':TWO,'data-chat-draft-writable':'true'})
  const job=page.mark('job-input','textbox',{'data-chat-draft-target':JOB,'data-chat-draft-writable':'true'})
  const form=page.element(), picker=page.element({chatAttachImage:''});form.selectors.set('[data-chat-attach-image]',picker)
  main.closest=selector=>selector==='form'?form:null;first.closest=selector=>selector==='form'?form:null;second.closest=selector=>selector==='form'?form:null;job.closest=selector=>selector==='form'?form:null
  let prompt:typeof main|null=null, slash:typeof main|null=null
  const render=()=>{
    const c=useChat.getState(), editor=c.draft.place==='editor'?MAIN:useAgentPrompt.getState().agent?(useAgentPrompt.getState().agent!.startsWith('hobkin:')?`durable:${useAgentPrompt.getState().agent!.slice(7)}`:`job:${useAgentPrompt.getState().agent}`):null
    if(prompt&&(!editor||prompt.getAttribute('data-chat-prompt-target')!==editor)){prompt.isConnected=false;prompt=null}
    if(editor){if(!prompt){prompt=page.mark('prompt','dialog',{'data-chat-prompt-target':editor,'data-chat-prompt-leaving':String(c.draft.leaving)});prompt.selectors.set('[data-chat-attach-image]',picker)}else prompt.attrs.set('data-chat-prompt-leaving',String(c.draft.leaving))}
    if(slash){slash.isConnected=false;slash=null}
    const list=slashList(c.draft.text,c.commands,c.slash)
    if(!editor&&list?.rows.length){slash=page.mark('slash','listbox',{'data-chat-slash-owner':MAIN});const rows=list.rows.map((row,i)=>{const n=page.element({chatSlashName:row.name});n.attrs.set('aria-selected',String(i===list.selected));n.parentElement=slash!;return n});slash.querySelectorAll=s=>s==='[data-chat-slash-name]'?rows:[]}
    const image=c.draft.attachments[0];if(image)form.selectors.set('[data-chat-image-id]',page.element({chatImageId:image.id}));else form.selectors.delete('[data-chat-image-id]')
    const quote=useQuotes.getState().byTarget.main?.[0];if(quote)form.selectors.set('[data-chat-quote-id]',page.element({chatQuoteId:quote.id}));else form.selectors.delete('[data-chat-quote-id]')
    const report=useReportReply.getState().report;if(report)form.selectors.set('[data-chat-context-chip]',page.element({chatContextChip:report.id}));else form.selectors.delete('[data-chat-context-chip]')
    page.changed()
  }
  const stops=[useChat.subscribe(render),useAgentPrompt.subscribe(render),useQuotes.subscribe(render),useReportReply.subscribe(render)];afterTest(t,()=>stops.forEach(stop=>stop()))
  let state=initialHostState,ready!:()=>void;const live=new Promise<void>(resolve=>{ready=resolve})
  const check=()=>{if(isLive(state)&&state.snapshotReady&&state.snapshot.connection==='connected')ready()}
  const connection=new HostConnection({discover:async()=>({url:host.url,token:host.token}),createSocket:url=>new WebSocket(url,{headers:{origin:DEV_UI_ORIGIN}} as unknown as string[]) as unknown as SocketLike,onMessage:m=>{state=applyHostMessage(state,m);check()},onLink:l=>{state=applyLink(state,l);check()},createUiDrive:()=>createMountedUiDrive(page.document)})
  afterTest(t,()=>connection.stop());connection.start();await live
  const twins=['abcdef01','abcdef02'].map(id=>({id,title:'Twin',state:'waiting',run:null,engine:{kind:'tier',tier:'fast'},createdAt:'2026-01-01T00:00:00.000Z',cwd:home} as unknown as HobkinSummary))
  hostStore.setState({...state,snapshot:{...state.snapshot,hobkins:twins,runs:[{id:'fixture-job',title:'Fixture job',kind:'background',state:'running',scheduleId:'session.fixture'}]}},true)
  const {commands}=await client.run<{commands:SlashCommand[]}>('slash.list')
  useChat.setState({commands,commandSeat:{home:state.home,epoch:state.epoch}});render()
  async function invoke(...args:string[]){const child=spawn(process.execPath,[cli,...args,'--json','--home',home],{cwd:home,env:{HOME:home,HOBKIN_HOME:home,PATH:process.env.PATH??''},stdio:['ignore','pipe','pipe']});const out:Buffer[]=[],err:Buffer[]=[];child.stdout.on('data',b=>out.push(b));child.stderr.on('data',b=>err.push(b));const [status]=await once(child,'close');return {status,out:Buffer.concat(out).toString(),err:Buffer.concat(err).toString()}}
  const ok=async(...args:string[]):Promise<ChatWindowReceipt>=>{const result=await invoke(...args);assert.equal(result.status,0,`${args.slice(0,3).join(" ")}: ${result.err}`);assert.doesNotMatch(result.out,/private (main|append|one|two|wrong|stale|covered|final|selected|report|routine)|Twin|fixture-file/);return JSON.parse(result.out).view.chat}
  const bad=async(...args:string[])=>{const result=await invoke(...args);assert.notEqual(result.status,0);assert.equal(result.out,'');assert.doesNotMatch(result.err,/private (main|append|one|two|wrong|stale|covered|final|selected|report|routine)|Twin|fixture-file/)}
  assert.equal((await ok('chat','draft','show','--to',MAIN)).state.hasText,false)
  await ok('chat','draft','set','--to',MAIN,'--text','private main')
  await ok('chat','draft','append','--to',MAIN,'--text','\nprivate append');assert.equal(useChat.getState().draft.text,'private main\nprivate append')
  await ok('chat','draft','set','--to',ONE,'--text','private one');await ok('chat','draft','set','--to',TWO,'--text','private two')
  assert.equal(agentDraftOf('hobkin:abcdef01'),'private one');assert.equal(agentDraftOf('hobkin:abcdef02'),'private two')
  second.attrs.set('data-chat-draft-writable','false');page.changed();assert.equal((await ok('chat','draft','show','--to',TWO)).state.writable,false)
  await bad('chat','draft','set','--to',TWO,'--text','private wrong');assert.equal(agentDraftOf('hobkin:abcdef02'),'private two')
  await bad('chat','draft','set','--to','durable:abcdef03','--text','private stale')
  await ok('chat','draft','set','--to',JOB,'--text','fixture job draft');assert.equal(agentDraftOf('fixture-job'),'fixture job draft')
  await ok('open','prompt','--to',JOB);assert.equal(useAgentPrompt.getState().agent,'fixture-job');await ok('chat','draft','append','--to',JOB,'--text',' more');assert.equal(agentDraftOf('fixture-job'),'fixture job draft more');useAgentPrompt.setState({agent:null})
  await ok('open','prompt','--to',ONE);assert.equal(useAgentPrompt.getState().agent,'hobkin:abcdef01');await bad('chat','draft','set','--to',MAIN,'--text','private covered');useAgentPrompt.setState({agent:null})
  await ok('open','prompt','--to',MAIN);assert.equal(useChat.getState().draft.place,'editor')
  const kept=await ok('chat','draft','keep','--to',MAIN);assert.equal(kept.state.kept.length,1);assert.equal(useChat.getState().draft.text,'')
  await ok('open','prompt','--to',MAIN);await ok('chat','draft','restore',kept.state.kept[0]!,'--to',MAIN);assert.equal(useChat.getState().draft.text,'private main\nprivate append')
  const deletion=await ok('chat','draft','delete','current','--to',MAIN);assert.equal(deletion.handoff,'choose-delete');assert.equal(useChat.getState().draft.leaving,true);assert.equal(useChat.getState().draft.text,'private main\nprivate append')
  useChat.getState().change({type:'leave-cancelled'});useChat.getState().change({type:'editor-toggled'})
  const listed=await ok('chat','commands','--target',MAIN);assert.ok(listed.commands?.some(row=>row.name==='/work'))
  await ok('chat','draft','set','--to',MAIN,'--text','/wor');const human=await ok('chat','command-handoff','/work','--target',MAIN);assert.equal(human.handoff,'execute-in-composer');assert.equal(useView.getState().screen,'home')
  await ok('chat','complete','/work','--target',MAIN);assert.equal(useChat.getState().draft.text,'/work ');assert.equal(useView.getState().screen,'home')
  await ok('chat','draft','set','--to',MAIN,'--text','/cle');await ok('chat','command-cancel','--target',MAIN);assert.equal(useChat.getState().draft.text,'/cle');await bad('chat','complete','/clear','--target',MAIN)
  useChat.getState().change({type:'typed',text:'private final'})
  assert.equal((await ok('chat','attach','image','--to',MAIN)).handoff,'choose-image')
  useChat.getState().attach([new File(['synthetic'],'fixture-file.txt',{type:'text/plain'})]);const failed=await ok('chat','draft','show','--to',MAIN);assert.equal(failed.state.problemPresent,true);assert.deepEqual(failed.state.images,[])
  useChat.getState().change({type:'attached',attachment:{id:'local:1000',name:'fixture-file.png',mimeType:'image/png',preview:'blob:fixture'}})
  await bad('chat','detach','image','local:999','--to',MAIN);await ok('chat','detach','image','local:1000','--to',MAIN);assert.equal(useChat.getState().draft.attachments.length,0)
  const selection=page.mark('selection','toolbar',{'data-chat-selection-id':'selection-fixture','data-chat-selection-target':'main'})
  const comment=page.element({chatSelectionComment:''});selection.selectors.set('[data-chat-selection-comment]',comment)
  selectionComments.set(selection as unknown as Element,{id:'selection-fixture',target:'main',add:()=>{addQuote('main','private selected words',null);selection.isConnected=false;page.changed();return true}})
  assert.equal((await ok('chat','selection','--to',MAIN)).chosen,'selection-fixture')
  await bad('chat','quote-selection','wrong-selection','--to',MAIN)
  const quoted=await ok('chat','quote-selection','selection-fixture','--to',MAIN);assert.equal(quoted.state.quotes.length,1)
  await ok('chat','detach','quote',quoted.state.quotes[0]!,'--to',MAIN);assert.equal(useQuotes.getState().byTarget.main,undefined)
  const {replyToReport,replyToRoutine}=await import('../src/features/reports/reply.ts')
  const report=page.mark('report','button',{'data-chat-context-kind':'report','data-chat-context-id':'report-one'})
  Object.assign(report,{click:()=>replyToReport({id:'report-one',title:'private report'} as never)})
  await bad('chat','attach','report','report-two','--to',MAIN)
  assert.equal((await ok('chat','attach','report','report-one','--to',MAIN)).state.context?.id,'report-one')
  await ok('chat','detach','report','report-one','--to',MAIN)
  const routine=page.mark('routine','button',{'data-chat-context-kind':'routine','data-chat-context-id':'routine-one'})
  Object.assign(routine,{click:()=>replyToRoutine({id:'routine-one',title:'private routine',file:'private routine path'})})
  assert.equal((await ok('chat','attach','routine','routine-one','--to',MAIN)).state.context?.kind,'routine')
  await ok('chat','detach','routine','routine-one','--to',MAIN)
  const {discussItem}=await import('../src/features/actions/discuss.ts'),{hostRows}=await import('../src/features/actions/host.ts')
  const [itemRow]=hostRows({decisions:[{id:'fixture-item',key:null,from:'hobkin',question:'Synthetic item?',tldr:'Synthetic item?',choices:[{value:'yes',label:'Yes'},{value:'no',label:'No'}],answerTo:{kind:'chat'},recommended:null,why:null,changed:null,at:'2026-01-01T00:00:00Z'}],waiting:null})
  assert.ok(itemRow);const item=page.mark('item','button',{'data-chat-context-kind':'item','data-chat-context-id':itemRow.id})
  Object.assign(item,{click:()=>discussItem(itemRow)})
  assert.equal((await ok('chat','attach','item',itemRow.id,'--to',MAIN)).state.context?.id,itemRow.id)
  await ok('chat','detach','item',itemRow.id,'--to',MAIN)
  const transcript=page.mark('transcript','log',{'data-chat-transcript-target':MAIN})
  const message=page.mark('message','listitem',{'data-chat-message-target':MAIN,'data-chat-message-id':'stored-message-one'});message.parentElement=transcript
  const link=page.element();link.attrs.set('href','#');let navigated=0;Object.assign(link,{click:()=>{navigated++}})
  const offer=page.element({chatInlineOffer:''});let applied=0;Object.assign(offer,{click:()=>{applied++}})
  const pet=page.mark('pet','button',{'data-hob-home':'','data-chat-pet':''});let poked=0;Object.assign(pet,{click:()=>{poked++}})
  const fold=page.element({chatCodeFold:''}), copy=page.element({chatCopy:''}), gloss=page.element({part:'gloss'});fold.attrs.set('aria-expanded','false')
  let copied=0, spoke=0;Object.assign(fold,{click:()=>{fold.attrs.set('aria-expanded',String(fold.getAttribute('aria-expanded')!=='true'));page.changed()}});Object.assign(copy,{click:()=>{copied++}});Object.assign(gloss,{click:()=>{spoke++}})
  message.querySelectorAll=()=>[fold,copy,gloss,offer,link]
  for(const [target,id] of [[ONE,'durable-transcript-one'],[TWO,'durable-transcript-two'],[JOB,'job-transcript-one']]){
    const root=page.mark(`transcript-${id}`,'log',{'data-chat-transcript-target':target!})
    const row=page.mark(`row-${id}`,'listitem',{'data-chat-message-target':target!,'data-chat-message-id':id!});row.parentElement=root
    const copy=page.element({chatCopy:''});Object.assign(copy,{click:()=>{copied++}});row.querySelectorAll=()=>[copy]
    const receipt=await ok('chat','show','--to',target!);assert.deepEqual(receipt.transcript?.map(r=>r.id),[id])
    const ref=receipt.transcript![0]!.controls[0]!.ref;await bad('chat','transcript-handoff',ref,'--to',MAIN)
    assert.equal((await ok('chat','transcript-handoff',ref,'--to',target!)).handoff,'copy-in-window')
  }
  const shown=await ok('chat','show','--to',MAIN);assert.equal(shown.transcript?.[0]?.id,'stored-message-one')
  assert.deepEqual((await ok('chat','show','--since','stored-message-one','--to',MAIN)).transcript,[])
  await bad('chat','show','--since','not-in-view','--to',MAIN)
  const controls=shown.transcript![0]!.controls;const foldRef=controls.find(c=>c.kind==='fold')!.ref,copyRef=controls.find(c=>c.kind==='copy')!.ref,glossRef=controls.find(c=>c.kind==='gloss')!.ref
  assert.equal((await ok('chat','transcript-fold',foldRef,'open','--to',MAIN)).transcript?.[0]?.controls.find(c=>c.ref===foldRef)?.expanded,true)
  await ok('chat','transcript-fold',foldRef,'close','--to',MAIN);assert.equal(fold.getAttribute('aria-expanded'),'false')
  assert.equal((await ok('chat','transcript-handoff',copyRef,'--to',MAIN)).handoff,'copy-in-window');assert.equal((await ok('chat','transcript-handoff',glossRef,'--to',MAIN)).handoff,'gloss-in-window');assert.equal(copied,0);assert.equal(spoke,0)
  const linkRef=controls.find(c=>c.kind==='link')!.ref;assert.equal((await ok('chat','transcript-handoff',linkRef,'--to',MAIN)).handoff,'link-in-window');assert.equal(navigated,0)
  const offerRef=controls.find(c=>c.kind==='inline')!.ref
  assert.equal((await ok('chat','transcript-handoff',offerRef,'--to',MAIN)).handoff,'inline-in-window');assert.equal(applied,0)
  const {petOffers}=await import('../src/avatar/pet-offer.ts')
  const generated=page.element({chatInlineOffer:'',chatPetOffer:''});let valid=true
  Object.assign(generated,{click:()=>{applied++}})
  petOffers.set(generated as unknown as Element,{kind:'pet-use',current:()=>valid})
  message.querySelectorAll=()=>[fold,copy,gloss,offer,link,generated]
  const discover=async(kind:'pet-use'|'pet-replace')=>(await ok('chat','show','--to',MAIN)).transcript![0]!.controls.find(c=>c.kind===kind)!.ref
  const useRef=await discover('pet-use')
  assert.equal((await ok('chat','transcript-handoff',useRef,'--to',MAIN)).handoff,'pet-use-in-window');assert.equal(page.document.activeElement,generated as unknown as Element);assert.equal(applied,0)
  petOffers.set(generated as unknown as Element,{kind:'pet-replace',current:()=>valid})
  await bad('chat','transcript-handoff',useRef,'--to',MAIN)
  const replaceRef=await discover('pet-replace');assert.notEqual(replaceRef,useRef)
  assert.equal((await ok('chat','transcript-handoff',replaceRef,'--to',MAIN)).handoff,'pet-replace-in-window');assert.equal(applied,0)
  const realFocus=generated.focus
  generated.focus=()=>{realFocus();valid=false}
  await bad('chat','transcript-handoff',replaceRef,'--to',MAIN);assert.equal(applied,0)
  generated.focus=realFocus
  await bad('chat','transcript-handoff',replaceRef,'--to',MAIN)
  assert.equal((await ok('chat','pet-handoff','--to',MAIN)).handoff,'pet-in-window');assert.equal(poked,0)
  await bad('chat','pet-handoff','--to',ONE);pet.isConnected=false;page.changed();await bad('chat','pet-handoff','--to',MAIN)
  fold.isConnected=false;page.changed();await bad('chat','transcript-fold',foldRef,'open','--to',MAIN)
  assert.equal(dispatches,0);assert.deepEqual(client.view.messages,before);assert.deepEqual(client.view.turns,turns);assert.equal(useChat.getState().draft.text,'private final')
})
