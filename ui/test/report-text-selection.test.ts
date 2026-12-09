import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createUiDrive, type UiDriveObservation } from '../src/app/ui-drive.ts'
import { mountedShell } from '../src/app/shell-window.ts'
import { hostStore } from '../src/lib/host/client.ts'
import { useView } from '../src/app/view-store.ts'
import { useReports } from '../src/features/reports/store.ts'
import { useChat } from '../src/features/chat/chat-store.ts'
import { isUiDriveAction, isUiDriveView } from '#shared/protocol/ui-drive.ts'
import { parseUiDrive } from 'hobkin/src/cli/ui-drive.mjs'
import { createInbox } from '../src/features/reports/inbox.ts'
import { commitReportPage } from '../src/features/reports/report-drive-binding.ts'
import { reportTextBlocks } from '../src/features/reports/text-selection-binding.ts'
import { mountedPage } from './mounted-page-fixture.ts'

// The native renderer's enrollment is reproduced with exact mounted nodes; Range and Selection
// stubs record the real boundary operations, not a simulated click, quote or text response.
test('read/choose selects the second identical published paragraph, with no text disclosure and no stale replacement', async t => {
  const oldHost=hostStore.getState(), oldView=useView.getState(), oldReports=useReports.getState()
  t.after(()=>{hostStore.setState(oldHost,true);useView.setState(oldView,true);useReports.setState(oldReports,true)})
  const report={id:'fixture',title:'Result',body:'Private fixture words\n\nPrivate fixture words',outcome:'completed'}
  hostStore.setState({link:'open',owner:{state:'live',limits:{images:0,imageBytes:0}},home:'/fixture/report-selection',snapshotReady:true,snapshot:{...oldHost.snapshot,connection:'connected',reports:[report]}})
  useReports.setState({sample:false,ready:true,inbox:createInbox([report]),openId:report.id})
  useView.setState({screen:'reports',veil:null,spotlight:false,trail:[]})
  const f=mountedPage(), owner=f.element(), root=f.element(), reader=f.element(), readerPage=f.element(), article=f.element(), part=f.element()
  owner.selectors.set('[data-report-drive-root]',root);root.selectors.set('[data-reader]',reader);reader.selectors.set('[data-reader-page]',readerPage);readerPage.selectors.set('[data-report-drive-page]',article)
  reader.attrs.set('data-reader',report.id);readerPage.attrs.set('data-reader-page',report.id);part.attrs.set('data-report-drive-part','full');part.parentElement=article;article.firstElementChild=part
  const blocks = [0,1,2].map(()=>{
    const text = {nodeType:3, data:'Private fixture words',get nodeValue(){return this.data}}
    const node = Object.assign(f.element(),{firstChild:text,childNodes:[text]})
    node.parentElement=part
    node.closest = selector=>selector==='[data-report-drive-part]'?part:null
    return node
  })
  const [first,second,unmarked] = blocks as [typeof blocks[number],typeof blocks[number],typeof blocks[number]]
  article.querySelectorAll=selector=>selector==='p[data-report-text-block]'?blocks:[]
  for(const node of [first,second])reportTextBlocks.set(node as unknown as HTMLElement,{})
  const release=commitReportPage(article as unknown as HTMLElement,report,null);t.after(release)
  let hit:typeof blocks[number]|undefined, selected:Range|null=null
  const selection={get isCollapsed(){return selected===null},get rangeCount(){return selected?1:0},removeAllRanges(){selected=null},addRange(range:Range){selected=range},getRangeAt(){return selected!}}
  const rect={left:1,right:11,top:1,bottom:11,width:10,height:10}
  Object.assign(f.document,{getSelection:()=>selection,elementFromPoint:()=>hit,createRange:()=>({startContainer:null,endContainer:null,startOffset:0,endOffset:0,setStart(text:unknown,offset:number){Object.assign(this,{startContainer:text,startOffset:offset});hit=blocks.find(node=>node.firstChild===text)},setEnd(text:unknown,offset:number){Object.assign(this,{endContainer:text,endOffset:offset})},getClientRects:()=>[rect]})})
  const drawn=(node:Element|null|undefined):node is HTMLElement=>!!node&&node.isConnected
  const shell=mountedShell(f.document,drawn,()=>true)
  let observation:UiDriveObservation={screen:'reports',routeKey:'reports',owner,visible:true,focus:null,overlay:null,overlayStack:[],selection:`reports:${report.id}`,controls:[]}
  const drive=createUiDrive({observe:()=>shell.inspect(observation),currentScreen:()=> 'reports',currentRoute:()=> 'reports',navigate:()=>{},subscribeView:()=>()=>{},shell:shell.shell,wait:async()=>{throw Error('selection must land synchronously')}})
  t.after(drive.dispose)
  const parse=(...args:string[])=>{const parsed=parseUiDrive('ui',args);assert.ok('action' in parsed);assert.ok(isUiDriveAction(parsed.action));return parsed.action}
  const read=async()=>{const result=await drive.run(parse('read'));assert.ok(result.ok);assert.ok(isUiDriveView(result.view));assert.ok(!JSON.stringify(result).includes('Private fixture words'));return result.view.controls?.filter(c=>c.role==='text-block')??[]}
  const choose=(ref:string,wireReady=()=>true)=>drive.run(parse('choose',ref,'select'),undefined,wireReady)
  const offered=await read();assert.equal(offered.length,2);assert.notEqual(offered[0]?.ref,offered[1]?.ref)
  assert.equal((await choose(offered[1]!.ref,()=>false)).ok,false);assert.equal(selected,null)
  const result=await choose(offered[1]!.ref);assert.ok(result.ok);assert.equal(result.view.effect,'text-select');assert.ok(isUiDriveView(result.view));assert.ok(!JSON.stringify(result).includes('Private fixture words'))
  assert.equal(selection.getRangeAt().startContainer,second.firstChild);assert.equal(selection.getRangeAt().endContainer,second.firstChild);assert.equal(selection.getRangeAt().startOffset,0);assert.equal(selection.getRangeAt().endOffset,second.firstChild.data.length)
  assert.equal((await read()).length,0);assert.equal((await choose(offered[0]!.ref)).ok,false)
  selection.removeAllRanges()
  const old=(await read())[1]!
  second.firstChild.data='Replacement words in the same native node'
  assert.equal((await choose(old.ref)).ok,false);assert.equal(selected,null)
  const refreshed=(await read())[1]!;assert.notEqual(refreshed.ref,old.ref)
  observation={...observation,overlay:'dialog',overlayStack:['dialog']}
  assert.equal((await choose(refreshed.ref)).ok,false);assert.equal(selected,null)
  observation={...observation,overlay:null,overlayStack:[]}
  const dirty=(await read())[1]!
  const oldChat=useChat.getState();t.after(()=>useChat.setState(oldChat,true));useChat.setState({draft:{...oldChat.draft,text:'Unsent fixture'}})
  assert.equal((await choose(dirty.ref)).ok,false);assert.equal(selected,null);useChat.setState(oldChat,true)
  const revised=(await read())[1]!;useReports.setState({selectionRevision:useReports.getState().selectionRevision+1})
  assert.equal((await choose(revised.ref)).ok,false);assert.equal(selected,null)
  const mounted=(await read())[1]!
  owner.isConnected=false;assert.equal((await choose(mounted.ref)).ok,false);assert.equal(selected,null);owner.isConnected=true
  const attached=(await read())[1]!
  second.isConnected=false;assert.equal((await choose(attached.ref)).ok,false);assert.equal(selected,null);second.isConnected=true
  const connected=(await read())[1]!
  hostStore.setState({link:'lost'});assert.equal((await choose(connected.ref)).ok,false);assert.equal(selected,null)
  assert.ok(!reportTextBlocks.has(unmarked as unknown as HTMLElement))
})
