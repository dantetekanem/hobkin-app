import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdirSync, writeFileSync, readFileSync, truncateSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { DEV_UI_ORIGIN } from '../../host/src/access.ts'
import { afterTest, Client, hostFor, temporaryDirectory } from '../../host/test/support.ts'
import type { FileContent } from '#shared/protocol/files.ts'
import type { UiDriveView } from '#shared/protocol/ui-drive.ts'
import { HostConnection, type SocketLike } from '../src/lib/host/connection.ts'
import { applyHostMessage, applyLink, initialHostState, isLive } from '../src/lib/host/state.ts'
import { mountedPage } from './mounted-page-fixture.ts'

const cli = fileURLToPath(new URL('../../packages/hobkin/src/cli/main.mjs', import.meta.url))

test('CLI previews exact admitted files and mounted image/error, returns to source without external opening', {timeout:120000}, async t => {
  const home = temporaryDirectory(t)
  let turns = 0
  const osFiles:Array<{path:string;chrome:boolean}> = [], osAddresses:string[]=[]
  const host = await hostFor(t,{root:home,keychain:false,integrationFolder:[],openFile:(path,pdf)=>{osFiles.push({path,chrome:pdf===true})},openSystem:url=>{osAddresses.push(url)},scripted:{reply:()=>{turns++;return {text:'unexpected'}}}})
  const client = await Client.connect(host)
  afterTest(t,()=>client.close()); await client.live()
  const [left,right] = ['left','right'].map(name=>{const dir=join(home,name);mkdirSync(dir);const path=join(dir,'same.txt');writeFileSync(path,`private ${name}`);return path}) as [string,string]
  const image = join(home,'picture.png'); writeFileSync(image,Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/pH0AAAAASUVORK5CYII=','base64'))
  const missing = join(home,'missing.txt'), large = join(home,'large.txt'), binary = join(home,'binary.dat')
  writeFileSync(large,Buffer.alloc(2*1024*1024+1,65));writeFileSync(binary,Buffer.from([0,1,2]))
  const hugeImage=join(home,'huge.png'), directory=join(home,'folder');writeFileSync(hugeImage,readFileSync(image));truncateSync(hugeImage,20*1024*1024+1);mkdirSync(directory)
  const unshown=join(home,'unshown.txt');writeFileSync(unshown,'must not read')
  const pdf=join(home,'guide.pdf'), program=join(home,'run.sh');writeFileSync(pdf,'synthetic PDF name');writeFileSync(program,'not executed')
  const page = mountedPage()
  Object.defineProperty(page.document.defaultView,'__TAURI_INTERNALS__',{value:{}})
  const oldLocation=Object.getOwnPropertyDescriptor(globalThis,'location')
  if(!oldLocation) Object.defineProperty(globalThis,'location',{configurable:true,value:{search:''}})
  const {createMountedUiDrive}=await import('../src/app/ui-drive-window.ts')
  const {useView}=await import('../src/app/view-store.ts')
  const {useSetup}=await import('../src/features/onboarding/store.ts')
  const {useTour}=await import('../src/features/tour/store.ts')
  const {useVoice}=await import('../src/features/voice/store.ts')
  const {hostStore}=await import('../src/lib/host/client.ts')
  const {useViewer}=await import('../src/features/viewer/store.ts')
  const {useLinkHandoff,confirmLinkHandoff}=await import('../src/features/viewer/link-handoff.ts')
  const {bindNativeDestination}=await import('../src/features/viewer/native-link.ts')
  const {useReports}=await import('../src/features/reports/store.ts')
  const {commitReportPage}=await import('../src/features/reports/report-drive-binding.ts')
  const {createInbox}=await import('../src/features/reports/inbox.ts')
  const oldReports=useReports.getState();afterTest(t,()=>useReports.setState(oldReports,true))
  afterTest(t,()=>useLinkHandoff.setState({request:null}))
  const oldObserver=Object.getOwnPropertyDescriptor(globalThis,'MutationObserver')
  const prev=[useView.getState(),useSetup.getState(),useTour.getState(),useVoice.getState(),hostStore.getState(),useViewer.getState()] as const
  Object.defineProperty(globalThis,'MutationObserver',{configurable:true,value:page.Observer})
  useView.setState({screen:'home',veil:null,spotlight:false,trail:[]});useSetup.setState({open:false});useTour.setState({open:false});useVoice.setState({open:false});useViewer.setState({path:null,open:false})
  afterTest(t,()=>{useView.setState(prev[0]);useSetup.setState(prev[1]);useTour.setState(prev[2]);useVoice.setState(prev[3]);hostStore.setState(prev[4],true);useViewer.setState(prev[5]);if(oldObserver)Object.defineProperty(globalThis,'MutationObserver',oldObserver);else Reflect.deleteProperty(globalThis,'MutationObserver');if(!oldLocation)Reflect.deleteProperty(globalThis,'location')})
  const links=[left,right,image,missing,large,binary,pdf,program,hugeImage,directory].map(path=>page.mark('fixture-file','link',{'data-file':path,href:'#'}))
  const addresses=['https://fixture.invalid/page','slack://channel?id=fixture','mailto:local@example.invalid']
  const addressNodes=addresses.map(href=>page.mark('fixture-address','link',{'data-ui-native-address':'',href}))
  const bad=page.mark('fixture-disallowed','link',{'data-ui-native-address':'',href:'javascript:doNotRun()'})
  const reviewId='change:fixture:one'
  const reviewNode=page.mark('fixture-review','button',{'data-review-id':reviewId,'data-ui-native-review':''})
  const readPaths:string[]=[]
  let sheet:ReturnType<typeof page.mark>|undefined, content:FileContent|undefined
  // Separate rendering and the actual native file.read command from the store intent. The DOM fixture simulates
  // layout / image decoding; its status marker is committed only after the real host read completes.
  const render=useViewer.subscribe(({path,open}, prior)=>{
    if(!open){if(sheet){sheet.isConnected=false;sheet=undefined;page.changed()}return}
    if(!path || (prior.open && prior.path===path))return
    queueMicrotask(()=>{
      const node=page.mark('fixture-sheet','dialog',{'data-ui-drive-overlay':'dialog','data-open':'','data-ui-file-viewer':path,'data-ui-file-generation':String(useViewer.getState().generation)});sheet=node
      const marker=page.element();marker.parentElement=node;marker.attrs.set('data-ui-file-status','loading');node.selectors.set('[data-ui-file-status]',marker)
      readPaths.push(path)
      void client.run<FileContent>('file.read',{path}).then(file=>{content=file;marker.attrs.set('data-ui-file-status',file.kind)},()=>{content=undefined;marker.attrs.set('data-ui-file-status','refused')}).finally(page.changed)
    })
  });afterTest(t,render)
  let handoffSheet:ReturnType<typeof page.mark>|undefined
  const stopHandoff=useLinkHandoff.subscribe(({request})=>{
    if(handoffSheet){handoffSheet.isConnected=false;handoffSheet=undefined;page.changed()}
    if(request)handoffSheet=page.mark('fixture-confirm','dialog',{'data-ui-drive-overlay':'dialog','data-open':'','data-ui-link-handoff':request.kind,'data-ui-link-target':request.target})
  });afterTest(t,stopHandoff)
  let submitted:Promise<unknown>|undefined
  const reviewOpened:string[]=[]
  const humanActions={environment:()=>({inMacWindow:true,hasHost:true}),openFile:()=>assert.fail('unexpected preview'),openInApp:(path:string,pdfInChrome?:boolean)=>{submitted=client.run('file.open',pdfInChrome?{path,pdfInChrome:true}:{path})},openAddress:(url:string)=>{submitted=client.run('system.open',{url})},openReview:(id:string)=>{reviewOpened.push(id)}}
  async function confirm(){const request=useLinkHandoff.getState().request!;assert.ok(request);assert.equal(confirmLinkHandoff(request,humanActions),true);await submitted;submitted=undefined;assert.equal(confirmLinkHandoff(request,humanActions),false)}
  let state=initialHostState,live!:()=>void
  const ready=new Promise<void>(resolve=>{live=resolve})
  const check=()=>{if(isLive(state)&&state.snapshotReady&&state.snapshot.connection==='connected')live()}
  const connection=new HostConnection({discover:async()=>({url:host.url,token:host.token}),createSocket:url=>new WebSocket(url,{headers:{origin:DEV_UI_ORIGIN}} as unknown as string[]) as unknown as SocketLike,onMessage:message=>{state=applyHostMessage(state,message);check()},onLink:link=>{state=applyLink(state,link);check()},createUiDrive:()=>createMountedUiDrive(page.document)})
  afterTest(t,()=>connection.stop());connection.start();await ready;hostStore.setState(state,true)
  async function invokeAt(homePath:string,...args:string[]){
    const child=spawn(process.execPath,[cli,...args,'--json','--home',homePath],{cwd:home,env:{HOME:home,HOBKIN_HOME:home,PATH:process.env.PATH??''},stdio:['ignore','pipe','pipe']})
    const out:Buffer[]=[],err:Buffer[]=[];child.stdout.on('data',b=>out.push(b));child.stderr.on('data',b=>err.push(b));const [status]=await once(child,'close');return {status,out:Buffer.concat(out).toString(),err:Buffer.concat(err).toString()}
  }
  const invoke=(...args:string[])=>invokeAt(home,...args)
  const success=async(...args:string[]):Promise<UiDriveView>=>{const result=await invoke(...args);assert.equal(result.status,0,result.err);assert.doesNotMatch(result.out,/private (left|right)|data:image/);return JSON.parse(result.out).view}
  const fail=async(...args:string[])=>{const result=await invoke(...args);assert.notEqual(result.status,0);assert.equal(result.out,'')}
  await fail('open','file',unshown);await fail('open','file','relative.txt');assert.deepEqual(readPaths,[]);assert.equal(osFiles.length,0);assert.equal(osAddresses.length,0)
  const staleRef=(await success('ui','read')).controls!.find(control=>control.role==='file-link'&&control.label===right)!.ref
  page.manualState(links[1]!, 'data-file', left);await fail('ui','click',staleRef);page.manualState(links[1]!, 'data-file', right);assert.equal(readPaths.length,0)
  const ref=(await success('ui','read')).controls!.find(control=>control.role==='file-link'&&control.label===right)!.ref
  assert.deepEqual((await success('ui','click',ref)).file,{path:right,status:'text',ref})
  assert.equal((content as FileContent|undefined)?.kind==='text'?(content as Extract<FileContent,{kind:'text'}>).text:null,'private right')
  assert.equal((await success('ui','back')).file?.status,'closed');assert.equal(page.activeElement(),links[1])
  await fail('ui','click',ref)
  assert.equal((await success('open','file',left)).file?.status,'text');await success('ui','leave');assert.equal(page.activeElement(),links[0])
  assert.equal((await success('open','file',image)).file?.status,'image');await success('ui','back')
  for(const path of [missing,large,binary,hugeImage,directory]) {assert.equal((await success('open','file',path)).file?.status,'refused');await success('ui','back')}
  assert.deepEqual(readPaths,[right,left,image,missing,large,binary,hugeImage,directory]);assert.equal(turns,0)
  assert.equal(osFiles.length,0);assert.equal(osAddresses.length,0)
  assert.equal((await success('open','file',left,'--system')).link?.kind,'system-file')
  assert.equal(osFiles.length,0);assert.equal((await success('ui','back')).link?.status,'closed')
  assert.equal(page.activeElement(),links[0]);assert.equal(osFiles.length,0)
  assert.equal((await success('open','file',left,'--system')).link?.status,'handoff');const staleRequest=useLinkHandoff.getState().request!
  hostStore.setState({epoch:state.epoch+1});assert.equal(confirmLinkHandoff(staleRequest,humanActions),false);assert.equal(osFiles.length,0);useLinkHandoff.getState().dismiss(staleRequest);hostStore.setState(state,true)
  assert.equal((await success('open','file',left,'--system')).link?.status,'handoff');await confirm()
  assert.equal(osFiles.length,1);assert.ok(osFiles[0]!.path.endsWith('/left/same.txt'));assert.equal(osFiles[0]!.chrome,false)
  assert.equal((await success('open','file',pdf)).link?.kind,'chrome');assert.equal(osFiles.length,1);await confirm()
  assert.equal(osFiles.length,2);assert.ok(osFiles[1]!.path.endsWith('/guide.pdf'));assert.equal(osFiles[1]!.chrome,true)
  assert.equal((await success('open','file',program,'--system')).link?.kind,'system-file');await assert.rejects(confirm());submitted=undefined;assert.equal(osFiles.length,2)
  const controlFor=async(label:string)=>(await success('ui','read')).controls!.find(control=>control.role==='native-link'&&control.label===label)!
  const labels=['Web link (fixture.invalid)','Slack link','Mail link']
  assert.equal((await success('ui','read')).controls!.filter(control=>control.role==='native-link').length,5, 'disallowed javascript scheme is not a ref')
  for(let i=0;i<labels.length;i++){
    const link=await controlFor(labels[i]!);assert.ok(link)
    assert.equal((await success('ui','click',link.ref)).link?.status,'handoff');assert.equal(osAddresses.length,i)
    assert.equal(useLinkHandoff.getState().request?.target,addresses[i]);await confirm()
  }
  assert.deepEqual(osAddresses,addresses);assert.ok(addressNodes.every(node=>node.isConnected));assert.ok(bad.isConnected)
  const review=await controlFor(reviewId);assert.deepEqual((await success('ui','click',review.ref)).link,{kind:'review',target:reviewId,status:'handoff',ref:review.ref});assert.deepEqual(reviewOpened,[])
  await success('ui','back');assert.equal(page.activeElement(),reviewNode)
  const reviewAgain=await controlFor(reviewId);await success('ui','click',reviewAgain.ref);await confirm();assert.deepEqual(reviewOpened,[reviewId])
  assert.deepEqual(readPaths,[right,left,image,missing,large,binary,hugeImage,directory]);assert.equal(turns,0)
  const wrong=join(home,'wrong');mkdirSync(join(wrong,'client'),{recursive:true});writeFileSync(join(wrong,'client','host.json'),readFileSync(join(home,'client','host.json')))
  assert.match((await invokeAt(wrong,'open','file',left)).err,/stale/)
  page.hide(true);await fail('open','file',left);assert.equal(readPaths.length,8);page.hide(false)
  // Linked report uses the native reader callback and a committed page, not a requested id.
  const reports=['first','second'].map(id=>({id,title:'Same report',body:`fixture ${id}`,outcome:'completed'}))
  hostStore.setState({...state,snapshot:{...state.snapshot,reports,runs:[{id:'agent-fixture',title:'Same agent',state:'running'}]}},true)
  useReports.setState({sample:false,ready:true,inbox:createInbox(reports),openId:'first'});useView.setState({screen:'reports'});page.mount('reports','first')
  const linkedReport=page.mark('fixture-report','link',{'data-ui-native-destination':'report'})
  const openedReports:string[]=[]
  bindNativeDestination(linkedReport as unknown as Element,{kind:'report',id:'second',open:()=>{
    openedReports.push('second');useReports.getState().open('second');page.content().firstElementChild!.attrs.set('data-ui-drive-selection','second')
    const article=page.mark('fixture-report-page','region',{'data-report-drive-page':''});commitReportPage(article as unknown as HTMLElement,reports[1]!,null);page.changed()
  }})
  const reportRef=await controlFor('second');assert.deepEqual((await success('ui','click',reportRef.ref)).link,{kind:'report',target:'second',status:'landed',ref:reportRef.ref});assert.deepEqual(openedReports,['second'])
  const agent=page.mark('fixture-agent','button',{'data-ui-native-destination':'agent'})
  bindNativeDestination(agent as unknown as Element,{kind:'agent',id:'agent-fixture',open:()=>{useView.getState().openAgentCanvas('agent-fixture');page.mount('agent:agent-fixture')}})
  const agentRef=await controlFor('agent-fixture');assert.deepEqual((await success('ui','click',agentRef.ref)).link,{kind:'agent',target:'agent-fixture',status:'landed',ref:agentRef.ref});assert.equal(page.mounted(),'agent:agent-fixture')
  await fail('ui','click',agentRef.ref)
  const routeBack=useView.subscribe((next,prior)=>{if(next.screen==='reports'&&prior.screen==='agent')page.mount('reports','second')});afterTest(t,routeBack)
  assert.equal((await success('ui','back')).screen,'reports');assert.equal(page.mounted(),'reports');assert.equal(useReports.getState().openId,'second')
})
