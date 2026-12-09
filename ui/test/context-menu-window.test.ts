import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createUiDrive, type UiDriveObservation } from '../src/app/ui-drive.ts'
import { createContextMenuWindow } from '../src/app/context-menu-window.ts'
import { defineIntegration } from '#shared/integration/manifest.ts'
import { Puzzle } from 'lucide-react'
import { commitMenuIndicator } from '../src/integration/committed-menu-indicator.ts'
import { hostStore } from '../src/lib/host/client.ts'
import { setWindowParts,windowParts } from '../src/integration/registry.ts'
import { useChat } from '../src/features/chat/chat-store.ts'
import { askHobkin } from '../src/features/home/Widgets.tsx'
import { nativeMenuRef, type NativeMenuEvidence } from '../src/app/native-menu-evidence.ts'

class ElementFixture {
  dataset: Record<string,string> = {}
  attributes: Record<string,string> = {}
  visible=true
  hit=true
  unavailable=false
  isConnected=true
  children:ElementFixture[]=[]
  area:ElementFixture|null=null
  popup:ElementFixture|null=null
  nav:ElementFixture|null=null
  click=()=>{}
  onKey=(_key:string)=>{}
  readonly role:string
  constructor(role:string) {this.role=role}
  getAttribute(name:string){return this.attributes[name]??null}
  closest(selector:string){return selector.includes('data-native-menu-popup')?this.popup:selector.startsWith('nav[')?this.nav:this.area}
  matches(selector:string){
    if(selector.includes(':disabled'))return this.unavailable
    if(selector==='[data-screen-menu], [data-agents-dock]')return false
    return selector.includes(`[role="${this.role}"]`)||this.role==='button'&&selector.includes('button')
  }
  querySelectorAll(){return this.children}
  dispatchEvent(event:{key:string}){this.onKey(event.key);return true}
  focus(){}
  mark(evidence:NativeMenuEvidence){
    if(evidence.kind==='trigger'){
      this.attributes['data-native-menu-trigger']=evidence.id
      this.attributes['data-native-menu-method']=evidence.method
    }else if(evidence.kind==='popup'){
      this.attributes['data-native-menu-popup']=evidence.id
    }else this.attributes['data-native-menu-item']=evidence.key
    return nativeMenuRef(evidence)(this as unknown as HTMLElement)
  }
}
const element=(node:ElementFixture)=>node as unknown as HTMLElement
const drawn=(node:Element|null|undefined):node is HTMLElement=>!!node&&(node as unknown as ElementFixture).visible
const hit=(node:HTMLElement)=> (node as unknown as ElementFixture).hit
const refAction=(op:'context-open'|'context-choose',ref:string)=>({kind:'shell' as const,op,ref})

function fixture(){
  let owner=new ElementFixture('region'), stack:NonNullable<UiDriveObservation['overlayStack']>=[], takeover=0
  const triggers:ElementFixture[]=[], popups:ElementFixture[]=[]
  let focus:string|null=null
  const page={querySelectorAll:(selector:string)=>selector==='[data-native-menu-trigger]'?triggers:popups,
    defaultView:{KeyboardEvent:class {readonly key:string;constructor(_type:string,init:{key:string}){this.key=init.key}}}} as unknown as Document
  const port=createContextMenuWindow(page,drawn,hit)
  const observe=()=>port.project({screen:'work',routeKey:'work',owner:element(owner),visible:true,focus,overlay:stack.length?'menu':null,selection:null,overlayStack:stack,controls:[]})
  let time=0
  const drive=createUiDrive({observe,shell:port.dispatch,currentScreen:()=> 'work',navigate:()=>{throw Error('unexpected navigation')},subscribeView:()=>()=>{},takeover:()=>takeover,wait:async()=>{time+=1000},now:()=>time})
  const trigger=(id:string,label:string,version='v1')=>{
    const node=new ElementFixture('button');node.area=owner;node.mark({kind:'trigger',id,label,method:'ellipsis',version});triggers.push(node);return node
  }
  const popup=(id:string,kind:'menu'|'submenu'='menu')=>{
    const node=new ElementFixture('menu');node.mark({kind:'popup',id});node.dataset.uiDriveOverlay=kind
    node.onKey=key=>{if(key==='Escape'){popups.splice(popups.indexOf(node),1);stack=stack.slice(0,-1)}}
    return node
  }
  const item=(root:ElementFixture,key:string,label:string,policy?:'choose'|'handoff'|'submenu',version='v1')=>{
    const node=new ElementFixture('menuitem');node.popup=root;node.mark({kind:'item',key,label,policy,version});root.children.push(node);return node
  }
  function show(root:ElementFixture){popups.push(root);stack=[...stack,root.dataset.uiDriveOverlay as 'menu'|'submenu']}
  function close(){popups.length=0;stack=[]}
  return {drive,port,owner:()=>owner,trigger,popup,item,show,close,stack:(next:NonNullable<UiDriveObservation['overlayStack']>)=>{stack=next},takeover:()=>{takeover++;port.reset()},replaceOwner:()=>{owner=new ElementFixture('region')},dispose:()=>drive.dispose(),triggers,focus:(next:string)=>{focus=next}}
}

async function read(f:ReturnType<typeof fixture>){const result=await f.drive.run({kind:'read'});assert.ok(result.ok);return result.view}

async function open(f:ReturnType<typeof fixture>,ref:string){const result=await f.drive.run(refAction('context-open',ref));assert.ok(result.ok);assert.equal(result.view.surface,'context-menu');return result.view}

test('opens the exact native ellipsis with no item effect; duplicate labels select only the issued row',async()=>{
  const f=fixture()
  try{
    const first=f.trigger('a','More'),second=f.trigger('b','More'),root=f.popup('b')
    const x=f.item(root,'x','Same','choose'),y=f.item(root,'y','Same','choose'),protectedItem=f.item(root,'final','Start work','handoff'),disabled=f.item(root,'disabled','Unavailable','choose'),covered=f.item(root,'covered','Covered','choose')
    disabled.unavailable=true;covered.hit=false
    let opens=0,firstEffects=0,secondEffects=0,protectedEffects=0
    first.click=()=>{throw Error('wrong ellipsis')};second.click=()=>{opens++;f.show(root)}
    x.click=()=>{firstEffects++;f.close()};y.click=()=>{secondEffects++;f.close()};protectedItem.click=()=>{protectedEffects++}
    const spoof=new ElementFixture('menuitem');spoof.popup=root;spoof.attributes['data-native-menu-item']='spoof';root.children.push(spoof)
    const before=await read(f);assert.deepEqual(before.controls?.map(c=>c.label),['More','More'])
    const offered=await open(f,before.controls![1]!.ref)
    assert.deepEqual([opens,firstEffects,secondEffects,protectedEffects],[1,0,0,0])
    assert.deepEqual(offered.controls?.map(c=>[c.label,c.disabled,c.gestures]),[['Same',false,['context-choose']],['Same',false,['context-choose']],['Start work',false,[]],['Unavailable',true,[]]])
    assert.equal((await f.drive.run(refAction('context-choose',offered.controls![2]!.ref))).ok,false)
    assert.equal((await f.drive.run(refAction('context-choose',offered.controls![3]!.ref))).ok,false)
    const picked=await f.drive.run(refAction('context-choose',offered.controls![1]!.ref))
    assert.ok(picked.ok);assert.equal(picked.view.overlay,null)
    assert.deepEqual([opens,firstEffects,secondEffects,protectedEffects],[1,0,1,0])
    assert.equal((await f.drive.run(refAction('context-choose',offered.controls![1]!.ref))).ok,false)
  }finally{f.dispose()}
})

test('marks only exact enrolled, painted and reachable triggers; stale version, takeover and replaced owner revoke refs',async()=>{
  const f=fixture()
  try{
    f.trigger('collision','One');f.trigger('collision','Two')
    const hidden=f.trigger('hidden','Hidden');hidden.visible=false
    const covered=f.trigger('covered','Covered');covered.hit=false
    const disabled=f.trigger('disabled','Disabled');disabled.unavailable=true
    const exact=f.trigger('exact','Exact'),root=f.popup('exact'),row=f.item(root,'choose','Choose','choose')
    const spoof=new ElementFixture('button');spoof.area=f.owner();spoof.attributes['data-native-menu-trigger']='fake';f.triggers.push(spoof)
    let clicks=0;exact.click=()=>{f.show(root)};row.click=()=>{clicks++;f.close()}
    const before=await read(f);assert.deepEqual(before.controls?.map(c=>c.label),['Disabled','Exact'])
    exact.mark({kind:'trigger',id:'exact',label:'Exact',method:'ellipsis',version:'v2'})
    assert.equal((await f.drive.run(refAction('context-open',before.controls![1]!.ref))).ok,false)
    const offered=await open(f,(await read(f)).controls![1]!.ref)
    f.takeover()
    assert.equal((await f.drive.run(refAction('context-choose',offered.controls![0]!.ref))).ok,false)
    const renewed=await read(f);assert.equal(renewed.surface,'context-menu')
    f.replaceOwner()
    assert.equal((await f.drive.run(refAction('context-choose',renewed.controls![0]!.ref))).ok,false)
    assert.equal(clicks,0)
  }finally{f.dispose()}
})

test('a nested native popup exposes only its own rows; Escape closes one layer and a competing overlay wins',async()=>{
  const f=fixture()
  try{
    const trigger=f.trigger('root','More'),root=f.popup('root'),sub=f.popup('root','submenu')
    const submenu=f.item(root,'sub','More options','submenu'),parentRow=f.item(root,'parent','Parent','choose'),leaf=f.item(sub,'leaf','Leaf','choose')
    let effects=0;trigger.click=()=>f.show(root);submenu.onKey=key=>{if(key==='ArrowRight')f.show(sub)};parentRow.click=leaf.click=()=>{effects++;f.close()}
    const top=await open(f,(await read(f)).controls![0]!.ref)
    const nested=await f.drive.run(refAction('context-choose',top.controls![0]!.ref));assert.ok(nested.ok)
    assert.deepEqual(nested.view.overlayStack,['menu','submenu']);assert.deepEqual(nested.view.controls?.map(c=>c.label),['Leaf']);assert.equal(effects,0)
    assert.equal((await f.drive.run(refAction('context-choose',top.controls![1]!.ref))).ok,false)
    const up=await f.drive.run({kind:'shell',op:'context-close'});assert.ok(up.ok);assert.deepEqual(up.view.overlayStack,['menu'])
    f.stack(['menu','dialog'])
    assert.equal((await f.drive.run(refAction('context-choose',up.view.controls![1]!.ref))).ok,false)
    assert.equal(effects,0)
  }finally{f.dispose()}
})


test('a current contributed status card opens without pressing its tab; Ask refuses a dirty composer then prepares only an unsent draft',async()=>{
  const f=fixture(),id='context-fixture',screen='status-fixture',host=hostStore.getState(),parts=windowParts(),chat=useChat.getState()
  const status={title:'Status',items:[{label:'Queue',value:'2'}],ask:{label:'Ask about the queue',prompt:'Explain the current queue'}}
  const registration={manifest:defineIntegration({id,name:'Fixture',line:'Fixture',commands:{},screens:[{id:screen,label:'Status',line:'Status',keywords:[]}]}),unknown:null,sample:()=>null,screens:[{id:screen,component:()=>null,icon:Puzzle}]}
  setWindowParts([registration]);hostStore.setState({link:'open',owner:{state:'live',limits:{images:0,imageBytes:0}},snapshotReady:true,snapshot:{...host.snapshot,connection:'connected'},integrationCatalog:[{id,running:true,name:'Fixture',line:'Fixture'}],slices:{[id]:{menu:status}}})
  useChat.setState({draft:{...chat.draft,text:'Keep these words',place:'input',leaving:false}})
  const node=f.trigger('status','Status'),nav=new ElementFixture('region')
  const card=new ElementFixture('tooltip');card.mark({kind:'popup',id:'status'});card.dataset.uiDriveOverlay='menu'
  node.nav=nav;node.dataset={uiDriveIntegration:id,uiDriveIntegrationTab:screen}
  node.mark({kind:'trigger',id:'status',label:'Status details',method:'status',version:'v1',open:()=>f.show(card),close:()=>f.close()})
  node.click=()=>{throw Error('the tab must not be pressed')}
  const uncommit=commitMenuIndicator(id,screen,element(node),element(nav),status,hostStore.getState())
  const title=f.item(card,'title','Status');title.mark({kind:'item',key:'title',label:'Status'})
  const readRow=f.item(card,'read','Queue: 2');readRow.mark({kind:'item',key:'read',label:'Queue: 2'})
  const ask=new ElementFixture('button');ask.popup=card;ask.mark({kind:'item',key:'ask',label:status.ask.label,policy:'choose',version:'v1',draft:status.ask.prompt});card.children.push(ask)
  ask.click=()=>{
    const original=Object.getOwnPropertyDescriptor(globalThis,'document')
    Object.defineProperty(globalThis,'document',{configurable:true,value:{querySelector:()=>({focus:()=>f.focus('chat')})}})
    try{askHobkin(status.ask.prompt)}finally{if(original)Object.defineProperty(globalThis,'document',original);else Reflect.deleteProperty(globalThis,'document')}
  }
  try{
    const before=(await read(f)).controls!;assert.deepEqual(before.map(c=>c.label),['Status details'])
    const offered=await open(f,before[0]!.ref)
    assert.equal(useChat.getState().draft.text,'Keep these words');assert.equal(useChat.getState().outbox,chat.outbox)
    assert.equal((await f.drive.run(refAction('context-choose',offered.controls![2]!.ref))).ok,false)
    assert.equal(useChat.getState().draft.text,'Keep these words')
    useChat.setState({draft:{...useChat.getState().draft,text:'',attachments:[],from:null}})
    const clean=await read(f)
    assert.deepEqual(offered.controls?.map(c=>c.label),['Status','Queue: 2','Ask about the queue'])
    assert.ok(!JSON.stringify(offered).includes(status.ask.prompt))
    assert.equal((await f.drive.run(refAction('context-choose',clean.controls![1]!.ref))).ok,false)
    const chosen=await f.drive.run(refAction('context-choose',clean.controls![2]!.ref));assert.ok(chosen.ok)
    assert.equal(useChat.getState().draft.text,status.ask.prompt);assert.equal(useChat.getState().outbox,chat.outbox)
    const next=await read(f);hostStore.setState({slices:{[id]:{menu:{...status,title:'Replacement'}}}})
    assert.equal((await f.drive.run(refAction('context-open',next.controls![0]!.ref))).ok,false,'new host slice without a fresh commit revokes status authority')
  }finally{uncommit();f.dispose();hostStore.setState(host,true);setWindowParts(parts);useChat.setState(chat,true)}
})
