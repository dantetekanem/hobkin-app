import assert from 'node:assert/strict'
import { test } from 'bun:test'
import { createElement, useState } from 'react'
import { mountView, passing, readViews } from './view-draws.ts'
import { HostConnection } from '../src/lib/host/connection.ts'
import { hostStore } from '../src/lib/host/client.ts'
import { initialHostState } from '../src/lib/host/state.ts'
import { emptyDraft } from '../src/features/chat/draft.ts'

assert.equal(process.env.HOBKIN_B14_NATIVE_FIXTURE,'1','native fixtures require the isolated subprocess')

// Only the animation and tooltip infrastructure is stood in for. Dialog, field, draft
// reducer, image-picker change event and upload/tray remain the application components.
const motion = Object.fromEntries(['div','li','section','ul','p'].map(tag => [tag, ({initial,animate,exit,variants,transition,...props}:any) => createElement(tag,props)]))
readViews({
  'motion/react': {motion, AnimatePresence:passing, useIsPresent:()=>true},
  'components/ui/tooltip.tsx': {Tooltip:passing,TooltipTrigger:({render}:any)=>render,TooltipContent:()=>null},
  'features/chat/ImagePreview.tsx': {ImagePreview:()=>null},
  'features/chat/ChatAvatar.tsx': {ChatAvatar:()=>null},
  'features/chat/StatusLine.tsx': {StatusLine:()=>null},

  'features/discovery/DiscoveryCard.tsx': {HomeTips:()=>null,DiscoveryCard:()=>null},

})
const {PromptEditor} = await import('../src/features/chat/PromptEditor.tsx')
const {useChat} = await import('../src/features/chat/chat-store.ts')
const picture = (name:string) => new File(['image'],name,{type:'image/png'})

test('native editor cancels or confirms deletion; chooser and paste attach only to unsent draft', async () => {
  const original = useChat.getState(), oldHost = hostStore.getState()
  const previous = HostConnection.prototype.command
  const reader = Object.getOwnPropertyDescriptor(globalThis,'FileReader')
  Object.defineProperty(globalThis,'FileReader',{configurable:true,value:class {result='data:image/png;base64,aW1hZ2U=';onload?:()=>void;readAsDataURL(){this.onload?.()}}})
  let n=0;const uploaded:string[]=[]
  HostConnection.prototype.command = (async (name:string,args:any)=>{
    if(name==='conversation.attach'){uploaded.push(args.name);return {id:`synthetic-${++n}`}}
    if(name==='conversation.detach')return {}
    throw Error(`Unexpected protected action: ${name}`)
  }) as typeof previous
  hostStore.setState({...initialHostState,link:'open',home:'/isolated',owner:{state:'live',limits:{images:5,imageBytes:1000000}}},true)
  useChat.setState({draft:{...emptyDraft,text:'Synthetic private draft',place:'editor'}})
  const view = await mountView(()=> <PromptEditor/>,true)
  type Node = typeof view.body
  const all = (node:Node):Node[]=>[node,...node.childNodes.flatMap(all)]
  const field = ()=> all(view.body).find(n=>n.tagName==='TEXTAREA')!
  const escape = ()=>all(view.body).find(n=>n.tagName==='DIV'&&n.attributes.class?.includes('bg-scrim'))!.click()
  const button = (text:string)=> all(view.body).find(n=>n.tagName==='BUTTON'&&n.textContent===text)!
  try {
    await view.change(()=>escape())
    assert.equal(useChat.getState().draft.leaving,true)
    await view.change(()=>field().pointerDown())
    assert.equal(useChat.getState().draft.leaving,false)
    assert.equal(useChat.getState().draft.text,'Synthetic private draft')
    await view.change(()=>escape())
    await view.change(()=>escape())
    assert.equal(useChat.getState().draft.kept.length,1)
    await view.change(()=>useChat.getState().change({type:'editor-toggled'}))
    await view.change(()=>useChat.getState().change({type:'typed',text:'Synthetic other draft'}))
    await view.change(()=>escape())
    await view.change(()=>button('Delete it').click())
    assert.equal(useChat.getState().draft.text,'')
    await view.change(()=>useChat.getState().change({type:'editor-toggled'}))
    const picker=all(view.body).find(n=>n.tagName==='INPUT'&&n.type==='file')!
    await view.change(()=>picker.pick([picture('chosen.png')]))
    await view.change(()=>field().paste([picture('pasted.png')]))
    assert.deepEqual(uploaded,['chosen.png','pasted.png'])
    assert.deepEqual(useChat.getState().draft.attachments.map(a=>a.handle),['synthetic-1','synthetic-2'])
  } finally {
    await view.unmount(); useChat.setState(original,true);hostStore.setState(oldHost,true);HostConnection.prototype.command=previous
    if(reader)Object.defineProperty(globalThis,'FileReader',reader);else Reflect.deleteProperty(globalThis,'FileReader')
  }
})

const {useAgentSlash} = await import('../src/features/work/use-agent-slash.ts')
const {SlashPanel} = await import('../src/features/chat/SlashPanel.tsx')
const {MessageText} = await import('../src/features/chat/markdown.ts')

test('native agent slash lists use the selected engine; completion retains arguments and click is explicit execution', async()=>{
  const original = hostStore.getState(), previous = HostConnection.prototype.command
  const requested:string[] = [], executed:unknown[]=[]
  HostConnection.prototype.command=(async(name:string,args:any)=>{
    if(name!=='slash.list')throw Error(`Unexpected command: ${name}`)
    const id = args.hobkin ?? args.run; requested.push(id)
    return {commands:[{name:id==='abcdef01'?'/fixture-one':'/fixture-two',description:'Synthetic command',source:id==='abcdef01'?'pi':'claude',count:1}]}
  }) as typeof previous
  hostStore.setState({...initialHostState,link:'open',home:'/isolated'},true)
  let control!:ReturnType<typeof useAgentSlash>, write!:(value:string)=>void, textNow='', setAgent!:(id:string)=>void
  function Box(){
    const [id,agent]=useState('abcdef01'),[text,setText]=useState('/fix')
    write=setText;setAgent=agent;textNow=text
    control=useAgentSlash({agent:{hobkin:id},text,setText,open:true,onRun:r=>executed.push(r)})
    return <SlashPanel {...control.panel}/>
  }
  const v=await mountView(()=> <Box/>)
  type Node=typeof v.container
  const all=(n:Node):Node[]=>[n,...n.childNodes.flatMap(all)]
  const row=(command:string)=>all(v.container).find(n=>n.attributes['data-chat-slash-name']===command)
  try {
    assert.ok(row('/fixture-one'));assert.equal(row('/fixture-two'),undefined)
    await v.change(()=>{assert.equal(control.drive.completes('/fixture-one'),true)})
    assert.equal(textNow,'/fixture-one ');assert.deepEqual(executed,[])
    await v.change(()=>write('/fixture-one some args'))
    assert.deepEqual(control.sent(textNow),{kind:'session',name:'/fixture-one',args:'some args'})
    await v.change(()=>{write('/fix');setAgent('abcdef02')})
    assert.ok(row('/fixture-two'));assert.equal(control.drive.completes('/fixture-one'),false);assert.equal(control.sourceOf('/fixture-two'),'claude');assert.equal(control.sourceOf('/fixture-one'),undefined)
    await v.change(()=>{assert.equal(control.drive.reach('/fixture-two'),true)})
    assert.deepEqual(executed,[])
    await v.change(()=>row('/fixture-two')!.click())
    assert.deepEqual(executed,[{kind:'session',name:'/fixture-two',args:''}]);assert.ok(requested.includes('abcdef01')&&requested.includes('abcdef02'))
  }finally{await v.unmount();hostStore.setState(original,true);HostConnection.prototype.command=previous}
})

test('native reply code fold expands and contracts without copying',async()=>{
  const v=await mountView(()=> <MessageText role="assistant" text={'```text\nSynthetic private body\n```\n\n<details>\n<summary>More</summary>\n\nFolded words\n\n</details>'}/>)
  type Node=typeof v.container
  const all=(n:Node):Node[]=>[n,...n.childNodes.flatMap(all)]
  const fold=()=>all(v.container).find(n=>'data-chat-code-fold'in n.attributes)!
  try{
    assert.equal(String(fold().attributes['aria-expanded']),'true')
    await v.change(()=>fold().click());assert.equal(String(fold().attributes['aria-expanded']),'false');assert.doesNotMatch(v.container.textContent,/Synthetic private body/)
    await v.change(()=>fold().click());assert.equal(String(fold().attributes['aria-expanded']),'true');assert.match(v.container.textContent,/Synthetic private body/)
    const details=all(v.container).find(n=>n.tagName==='DETAILS')!,summary=all(v.container).find(n=>n.tagName==='SUMMARY')!
    assert.ok(details&&summary);assert.equal('open'in details.attributes,false)
    await v.change(()=>summary.click());assert.equal('open'in details.attributes,true)
    await v.change(()=>summary.click());assert.equal('open'in details.attributes,false)
  }finally{await v.unmount()}
})

const {Composer}=await import('../src/features/chat/Composer.tsx')
const {selectedSlice}=await import('../src/features/selection/slice.ts')
const {addQuote,useQuotes}=await import('../src/features/selection/quotes.ts')

test('native composer drop attaches only over chat; selected message ranges route to their own boxes',async()=>{
  const oldChat=useChat.getState(),oldHost=hostStore.getState(),oldQuotes=useQuotes.getState(),previous=HostConnection.prototype.command
  const globals=['FileReader','addEventListener','removeEventListener'] as const
  const descriptors=globals.map(key=>Object.getOwnPropertyDescriptor(globalThis,key))
  const handlers=new Map<string,(e:any)=>void>()
  Object.defineProperty(globalThis,'addEventListener',{configurable:true,value:(name:string,handler:(e:any)=>void)=>handlers.set(name,handler)})
  Object.defineProperty(globalThis,'removeEventListener',{configurable:true,value:(name:string)=>handlers.delete(name)})
  Object.defineProperty(globalThis,'FileReader',{configurable:true,value:class{result='data:image/png;base64,aW1hZ2U=';onload?:()=>void;readAsDataURL(){this.onload?.()}}})
  const uploads:string[]=[]
  HostConnection.prototype.command=(async(name:string,args:any)=>{if(name==='conversation.attach'){uploads.push(args.name);return{id:'drop-handle'}}throw Error(`Unexpected ${name}`)}) as typeof previous
  hostStore.setState({...initialHostState,link:'open',home:'/isolated',owner:{state:'live',limits:{images:5,imageBytes:1000000}}},true)
  useChat.setState({draft:emptyDraft});useQuotes.setState({byTarget:{}})
  const scroll={scroller:{current:null},content:{current:null},pinned:true,jumpToLatest(){},stick(){},scrollByPage(){},onScroll(){}}
  const v=await mountView(()=> <><div data-chat-side=""><Composer scroll={scroll} followWithin={{current:null}}/></div><div data-canvas-screen="agent:one"><div data-quote-box="hobkin:abcdef01"/><p>private first</p></div><div data-canvas-screen="agent:two"><div data-quote-box="hobkin:abcdef02"/><p>private second</p></div></>,true)
  type Node=typeof v.container
  const all=(n:Node):Node[]=>[n,...n.childNodes.flatMap(all)]
  try{
    const field=all(v.container).find(n=>n.tagName==='TEXTAREA')!
    const drop=(target:Node)=>handlers.get('drop')!({target,dataTransfer:{types:['Files'],files:[picture('dropped.png')]},preventDefault(){}})
    await v.change(()=>drop(v.container));assert.deepEqual(uploads,[])
    await v.change(()=>drop(field));assert.deepEqual(uploads,['dropped.png']);assert.equal(useChat.getState().draft.attachments[0]?.handle,'drop-handle')
    for(const [i,word] of ['first','second'].entries()){
      const node=all(v.container).find(n=>n.tagName==='P'&&n.textContent===`private ${word}`)!
      Object.defineProperty(document,'getSelection',{configurable:true,value:()=>({isCollapsed:false,rangeCount:1,toString:()=>node.textContent,getRangeAt:()=>({commonAncestorContainer:node,getBoundingClientRect:()=>({width:50,height:10,top:50,bottom:60,left:5,right:55})})})})
      const slice=selectedSlice(null)!;assert.equal(slice.target,`hobkin:abcdef0${i+1}`);assert.equal(slice.text,`private ${word}`)
      addQuote(slice.target,slice.text,slice.from)
    }
    assert.equal(useQuotes.getState().byTarget.main,undefined)
    assert.equal(useQuotes.getState().byTarget['hobkin:abcdef01']?.[0]?.text,'private first')
    assert.equal(useQuotes.getState().byTarget['hobkin:abcdef02']?.[0]?.text,'private second')
  } finally {await v.unmount();useChat.setState(oldChat,true);hostStore.setState(oldHost,true);useQuotes.setState(oldQuotes,true);HostConnection.prototype.command=previous;globals.forEach((key,i)=>{const old=descriptors[i];if(old)Object.defineProperty(globalThis,key,old);else Reflect.deleteProperty(globalThis,key)})}
})

const {HistoryView}=await import('../src/features/chat/HistoryView.tsx')

test('native saved durable transcript offers Back and never Reopen',async()=>{
  let back=0,close=0
  const v=await mountView(()=> <HistoryView title="Same durable title" when="Yesterday" source="agent" conversation={{id:'hobkin:abcdef01',messages:[{role:'user',text:'private abcdef01',at:null},{role:'assistant',text:'reply abcdef01',at:null}],earlier:0,cut:false}} error={null} onBack={()=>back++} onClose={()=>close++}/>)
  type Node=typeof v.container
  const all=(n:Node):Node[]=>[n,...n.childNodes.flatMap(all)]
  try{
    assert.match(v.container.textContent,/private abcdef01/);assert.match(v.container.textContent,/reply abcdef01/);assert.doesNotMatch(v.container.textContent,/Reopen/)
    await v.change(()=>all(v.container).find(n=>n.attributes['aria-label']==='Earlier conversations')!.click())
    await v.change(()=>all(v.container).find(n=>n.tagName==='BUTTON'&&n.textContent==='Back to now')!.click())
    assert.equal(back,1);assert.equal(close,1)
  }finally{await v.unmount()}
})

const {StepItem}=await import('../src/features/agent-activity/StepView.tsx')
const {stepsOf}=await import('../src/features/agent-activity/steps.ts')
const {ReplyActions}=await import('../src/features/hobkins/TaskFiles.tsx')

test('native completed job row has a stable target and durable inline choice requires an explicit click',async()=>{
  const asked:unknown[]=[]
  const entry={id:'stored-job-reply',kind:'assistant' as const,state:'completed' as const,text:'Job done.\n\n```text\nfixture\n```'}
  const [finished]=stepsOf([entry]);const [writing]=stepsOf([{...entry,id:'writing-job-reply',state:'running'}])
  const v=await mountView(()=> <><StepItem step={finished!} ended={true} timeOf={()=>undefined} transcriptTarget="job:fixture-job"/><StepItem step={writing!} ended={false} timeOf={()=>undefined} transcriptTarget="job:fixture-job"/><ReplyActions reply="Should I continue?" request={async (text,shipping)=>{asked.push([text,shipping])}}/></>)
  type Node=typeof v.container
  const all=(n:Node):Node[]=>[n,...n.childNodes.flatMap(all)]
  try{
    const rows=all(v.container).filter(n=>'data-chat-message-target'in n.attributes)
    assert.equal(rows.length,1);assert.equal(rows[0]?.attributes['data-chat-message-id'],'stored-job-reply');assert.equal(rows[0]?.attributes['data-chat-message-target'],'job:fixture-job')
    const buttons=all(v.container).filter(n=>'data-chat-inline-offer'in n.attributes)
    assert.equal(buttons.length,2);assert.deepEqual(asked,[])
    // Synthetic effect sink, not a real delivery or approval.
    await v.change(()=>buttons[1]!.click());assert.deepEqual(asked,[[buttons[1]!.textContent,false]])
  }finally{await v.unmount()}
})
