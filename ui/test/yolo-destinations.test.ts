import assert from 'node:assert/strict'
import {test} from 'node:test'
import {hostStore} from '../src/lib/host/client.ts'
import {useView} from '../src/app/view-store.ts'
import {useReports} from '../src/features/reports/store.ts'
import {commitReportPage} from '../src/features/reports/report-drive-binding.ts'
import {sampleWork} from '../src/features/work/sample.ts'
import {SAMPLE_YOLO} from '../src/features/settings/yolo.ts'
import {mountedYoloChoices} from '../src/app/yolo-choices.ts'
import {mountedPage} from './mounted-page-fixture.ts'
import type {UiDriveObservation} from '../src/app/ui-drive.ts'

test('a YOLO report link requires the publication that was offered, and its mounted reader, not an identical ID on a replacement',()=>{
  const oldHost=hostStore.getState(),oldReports=useReports.getState(),oldView=useView.getState()
  const project='first', report={id:'work.first.yolo:1',scheduleId:'work.first.yolo',title:'Fixture',body:'Original',outcome:'completed'}
  const copy={...report,body:'Replacement'}
  const work={...sampleWork(),yolo:{...SAMPLE_YOLO,projects:[{...SAMPLE_YOLO.projects[0]!,slug:project}]}}
  const f=mountedPage(), page=f.document
  let clicks=0
  const publish=(r:typeof report)=>{
    hostStore.setState({home:'/fixture',link:'open',epoch:1,snapshotReady:true,owner:oldHost.owner?.state==='live'?oldHost.owner:{state:'live',limits:{images:0,imageBytes:0}},snapshot:{...oldHost.snapshot,connection:'connected',reports:[r]},work})
    useReports.setState({sample:false,ready:true,inbox:{...useReports.getState().inbox,reports:[r]}})
  }
  const at=(screen:string,selection:string|null=null):UiDriveObservation=>({screen,routeKey:screen,owner:f.content(),selection,visible:true,focus:null,overlay:null,overlayStack:[],controls:[]})
  const drive=mountedYoloChoices(page,(n):n is HTMLElement=>!!n&&n.isConnected,()=>true)
  try {
    publish(report)
    const owner=hostStore.getState().owner
    function enter() {
      f.mount('yolo');useView.setState({screen:'yolo'})
      const root=f.mark('page','region',{'data-yolo-page':''}),card=f.element({yoloCard:project})
      const button=Object.assign(f.element({yoloFollowKind:'report',yoloFollowTarget:report.id,yoloFollowEffect:'navigate'}),{tagName:'BUTTON',click(){clicks++;useView.getState().openScreen('reports');f.mount('reports',report.id)}})
      button.attrs.set('aria-label','YOLO report')
      root.selectors.set('[data-yolo-card]',card);card.selectors.set('[data-yolo-follow-kind]',button)
      const reader=drive.start({kind:'open-yolo',project,inspect:true},at('yolo'),()=>true)!
      const r=reader(at('yolo'));assert(typeof r==='object'&&'targets' in r&&r.targets.length===1)
      return {kind:'open-yolo' as const,project,follow:r.targets[0]!.ref}
    }
    const replaced=enter()
    hostStore.setState({owner,snapshot:{...hostStore.getState().snapshot,reports:[copy]}})
    useReports.setState({inbox:{...useReports.getState().inbox,reports:[copy]}})
    assert.equal(drive.start(replaced,at('yolo'),()=>true),undefined)
    assert.equal(clicks,0)
    const choice=enter(),land=drive.start(choice,at('yolo'),()=>true)!
    assert.equal(clicks,1)
    const after=at('reports','reports:'+report.id), article=f.mark('page','article',{'data-report-drive-page':''}) as unknown as HTMLElement
    assert.equal(land(after),'pending')
    const undoWrong=commitReportPage(article,report,null)
    assert.equal(land(after),'pending');undoWrong()
    const undo=commitReportPage(article,copy,null)
    assert.deepEqual(land(after),{project,follow:choice.follow,kind:'report',target:report.id,status:'opened',screen:'reports'})
    undo();assert.equal(clicks,1)
  } finally { drive.clear();hostStore.setState(oldHost,true);useReports.setState(oldReports,true);useView.setState(oldView,true) }
})
