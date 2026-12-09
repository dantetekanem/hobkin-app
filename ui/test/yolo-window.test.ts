import {test} from 'node:test'
import assert from 'node:assert/strict'
import {hostStore} from '../src/lib/host/client.ts'
import {useView} from '../src/app/view-store.ts'
import {sampleWork} from '../src/features/work/sample.ts'
import {SAMPLE_YOLO} from '../src/features/settings/yolo.ts'
import {openMountedYolo} from '../src/app/yolo-window.ts'
import type {UiDriveObservation} from '../src/app/ui-drive.ts'
import type {OpenYoloAction} from 'hobkin/src/cli/work/yolo-window-contract.mjs'

function fixture(){
  const oldHost=hostStore.getState(),oldView=useView.getState();
  const yolo={...SAMPLE_YOLO,rules:{mostLines:900},projects:[{...SAMPLE_YOLO.projects[0]!,name:'Same name',slug:'first',ready:false,on:false,rules:{mostLines:700},overrides:['mostLines'],checkedAt:'2026-01-01T00:00:00.000Z',parts:[]},{...SAMPLE_YOLO.projects[0]!,name:'Same name',slug:'second',ready:false,rules:{mostLines:900},overrides:[],checkedAt:null,parts:[]}]};
  const work={...sampleWork(),yolo,enabled:false};
  hostStore.setState({link:'open',owner:{state:'live',limits:{images:0,imageBytes:0}},snapshotReady:true,snapshot:{...oldHost.snapshot,connection:'connected'},work});
  useView.setState({screen:'home',trail:[]});
  let active:unknown=null,covered=false,dialog=false,allowed=true,danger=0;
  const mark=(attrs:Record<string,string>={},click=()=>{})=>{const node={isConnected:true,getAttribute:(key:string)=>attrs[key]??null,hasAttribute:(key:string)=>key in attrs,matches:()=>false,closest:()=>null,scrollIntoView:()=>{},focus:()=>{active=node},click,querySelectorAll:(_selector:string):unknown[]=>[],getClientRects:()=>[]};return node};
  const firstReady=mark({'data-yolo-readiness':'first'}),secondReady=mark({'data-yolo-readiness':'second'});
  let expandedFirst=false,expandedSecond=false;
  const firstToggle={...mark(),getAttribute:(key:string)=>key==='aria-expanded'?String(expandedFirst):null,click:()=>{expandedFirst=true;first.dataset.yoloEvidence=JSON.stringify({checkedAt:yolo.projects[0]!.checkedAt,ready:false,parts:[]})}};
  const secondToggle={...mark(),getAttribute:(key:string)=>key==='aria-expanded'?String(expandedSecond):null,click:()=>{expandedSecond=true;second.dataset.yoloEvidence=JSON.stringify({checkedAt:null,ready:false,parts:[]})}};
  firstToggle.focus=()=>{active=firstToggle};secondToggle.focus=()=>{active=secondToggle};
  const first={...firstReady,dataset:{yoloEvidence:''},querySelectorAll:(s:string)=>s==='button[data-yolo-readiness-toggle]'?[firstToggle]:[]};
  const second={...secondReady,dataset:{yoloEvidence:''},querySelectorAll:(s:string)=>s==='button[data-yolo-readiness-toggle]'?[secondToggle]:[]};
  const cards=[{...mark({'data-yolo-card':'first'}),querySelectorAll:()=>[first]},{...mark({'data-yolo-card':'second'}),querySelectorAll:()=>[second]}];
  const settings=mark({},()=>{dialog=true});
  const row={...mark({'data-rule':'mostLines'}),dataset:{yoloRuleScope:'',yoloRuleSource:'global',yoloRuleValue:'900'}};row.focus=()=>{active=row};row.click=()=>{danger++};
  const select={...mark(),value:'',options:[{value:''},{value:'first'},{value:'second'}],dispatchEvent:()=>{row.dataset={yoloRuleScope:select.value,yoloRuleSource:select.value==='first'?'override':select.value==='second'?'inherited':'global',yoloRuleValue:select.value==='first'?'700':'900'}}};
  const popup={...mark(),querySelectorAll:(s:string)=>s==='select[data-scope]'?[select]:s==='[data-rule]'?[row]:[]};
  const root={...mark(),querySelectorAll:(s:string)=>s==='[data-yolo-card]'?cards:s==='button[data-yolo-settings]'?[settings]:[]};
  const page={get activeElement(){return active},querySelectorAll:(s:string)=>s==='[data-yolo-page]'?[root]:s==='[data-yolo-rules-dialog]'&&dialog?[popup]:s.startsWith('[role="dialog"]')&&dialog?[popup,...(covered?[mark()]:[])]:[]} as unknown as Document;
  const observation=():UiDriveObservation=>({screen:useView.getState().screen,routeKey:useView.getState().screen,visible:true,owner:dialog?null:root,focus:active?'screen':null,overlay:dialog||covered?'dialog':null,overlayStack:dialog||covered?['dialog']:[],selection:null,controls:[]});
  const open=(action:OpenYoloAction)=>openMountedYolo(action,observation(),page,(node):node is HTMLElement=>!!node,()=>true,()=>allowed);
  return {work,open,observation,covered:()=>{covered=true},expire:()=>{allowed=false},danger:()=>danger,firstExpanded:()=>expandedFirst,secondExpanded:()=>expandedSecond,close:()=>{hostStore.setState(oldHost,true);useView.setState(oldView,true)}};
}

test('exact namesake readiness selects only one card and shows old saved evidence without enabling Work or YOLO',()=>{
  const f=fixture();try{
    const land=f.open({kind:'open-yolo',project:'first',readiness:true})!;
    assert.equal(land(f.observation()),undefined);assert.equal(land(f.observation()),undefined);
    assert.deepEqual(land(f.observation()),{project:'first',readiness:true,checkedAt:'2026-01-01T00:00:00.000Z',ready:false,parts:[]});
    assert.equal(f.firstExpanded(),true);assert.equal(f.secondExpanded(),false);
    assert.equal(hostStore.getState().work,f.work);assert.equal(f.danger(),0);
  }finally{f.close()}
});

test('exact namesake rule scope reports mounted saved override versus inherited',()=>{
  for(const [project,source,value] of [['first','override',700],['second','inherited',900]] as const){
    const f=fixture();try{
      const land=f.open({kind:'open-yolo',project,rule:'mostLines'})!;
      assert.equal(land(f.observation()),undefined);assert(land.ownsDialog());
      assert.equal(land(f.observation()),undefined);assert.equal(land(f.observation()),undefined);
      assert.deepEqual(land(f.observation()),{project,rule:'mostLines',source,value});
      assert.equal(hostStore.getState().work,f.work);assert.equal(f.danger(),0);
    }finally{f.close()}
  }
});

test('missing, covered and expired targets never reach a control',()=>{
  const f=fixture();try{
    assert.equal(f.open({kind:'open-yolo',project:'absent',readiness:true}),undefined);
    const land=f.open({kind:'open-yolo',project:'second',rule:'mostLines'})!;
    assert.equal(land(f.observation()),undefined);f.covered();assert.equal(land.ownsDialog(),false);assert.equal(land(f.observation()),undefined);
    f.expire();assert.equal(land(f.observation()),undefined);assert.equal(f.danger(),0);
  }finally{f.close()}
});
