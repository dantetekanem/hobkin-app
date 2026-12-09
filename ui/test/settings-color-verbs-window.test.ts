import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isColorVerbsAction, isColorVerbsReceipt, matchesColorVerbsReceipt, parseColorVerbsArgs } from 'hobkin/src/cli/color-verbs-settings-contract.mjs'
import { applyMountedColorVerbsSettings } from '../src/features/settings/color-verbs-settings-window.ts'

test('color and working-verbs grammar accepts actual editor values and rejects unsafe shapes', () => {
  const color = parseColorVerbsArgs('tool-color',['set','MCP__Example','#A0B1C2'])
  assert.deepEqual(color,{kind:'tool-color-set',tool:'mcp__example',color:'#A0B1C2'})
  assert.deepEqual(parseColorVerbsArgs('tool-color',['reset','Read']),{kind:'tool-color-reset',tool:'read'})
  assert.deepEqual(parseColorVerbsArgs('tool-color',['reset-all']),{kind:'tool-color-reset-all'})
  assert.deepEqual(parseColorVerbsArgs('working-verbs',['set','running','Sprinting\nDashing']),{kind:'working-verbs-set',action:'running',text:'Sprinting\nDashing'})
  assert.deepEqual(parseColorVerbsArgs('working-verbs',['reset']),{kind:'working-verbs-reset'})
  for (const [noun,args] of [
    ['tool-color',['set','bad name','#ffffff']],['tool-color',['set','read','red']],['tool-color',['set','read','#ffffff00']],
    ['working-verbs',['set','shell','Do it']],['working-verbs',['set','thinking','x'.repeat(4001)]],['other',['reset']],
  ] as const) assert.throws(()=>parseColorVerbsArgs(noun,args))
  assert.equal(isColorVerbsAction({kind:'tool-color-reset-all',extra:true}),false)
  assert.equal(isColorVerbsAction({kind:'working-verbs-set',action:'working',text:['Work']}),false)
  const handoff={...color,status:'pending',result:{handoff:true}}
  assert.equal(isColorVerbsReceipt(handoff),true)
  assert.equal(matchesColorVerbsReceipt(color,handoff),true)
  assert.equal(matchesColorVerbsReceipt({...color,color:'#ffffff'},handoff),false)
  assert.equal(isColorVerbsReceipt({...handoff,result:{handoff:false}}),false)
  assert.equal(isColorVerbsReceipt({...color,status:'applied'}),false)
})

function fixture() {
  let active: HTMLElement | null = null
  let showPanel = false
  const style = {display:'block',visibility:'visible',opacity:'1'}
  const page: Record<string, any> = {
    hidden:false, hasFocus:()=>true, defaultView:{getComputedStyle:()=>style},
    querySelector:(selector:string)=>selector==='[data-active-canvas-screen="settings"]'?owner:null,
    querySelectorAll:(selector:string)=>selector==='[data-working-verbs-settings-panel]'&&showPanel?[panel]:[],
    get activeElement(){return active}, set activeElement(value:HTMLElement|null){active=value},
  }
  const make = (attrs:Record<string,string>={}) => {
    const node:Record<string,any> = {
      attrs, dataset:Object.fromEntries(Object.entries(attrs).map(([key,value])=>[key.replace(/^data-/,'').replace(/-([a-z])/g,(_,letter:string)=>letter.toUpperCase()),value])),
      ownerDocument:page, parentElement:null, isConnected:true, disabled:false,
      querySelectorAll:(selector:string)=>node.children.get(selector)??[], children:new Map<string,HTMLElement[]>(),
      getClientRects:()=>[{}], getAttribute:(name:string)=>attrs[name]??null,
      matches:(selector:string)=>selector.includes(':disabled')&&node.disabled || selector.includes('[aria-disabled="true"]')&&attrs['aria-disabled']==='true',
      closest:()=>null, focus:()=>{active=node as unknown as HTMLElement}, scrollIntoView:()=>{}, click:()=>{},
    }
    return node as unknown as HTMLElement & {children:Map<string,HTMLElement[]>;attrs:Record<string,string>;dataset:Record<string,string>;open:boolean;disabled:boolean;click:()=>void}
  }
  const owner=make(), root=make(), appearance=make({'aria-label':'Day and night'}), verbs=make({'aria-label':'Working verbs'})
  owner.children.set('[data-canvas-screen="settings"] > [data-ui-drive-content="settings"] > [data-settings-root]',[root])
  root.children.set('section[aria-label]',[appearance,verbs])
  const details=Object.assign(make(),{open:false})
  const colorInput=Object.assign(make({'data-color-verbs-control':'tool-color','data-color-verbs-tool':'read'}),{value:'#abcdef'})
  const customName=Object.assign(make({'data-color-verbs-control':'tool-name'}),{value:'existing draft'})
  const resetTool=make({'data-color-verbs-control':'tool-reset','data-color-verbs-tool':'mcp__example'})
  const resetAll=make({'data-color-verbs-control':'tool-reset-all'})
  appearance.children.set('details[data-color-verbs-editor]',[details])
  appearance.children.set('[data-color-verbs-control]',[colorInput,customName,resetTool,resetAll])
  const edit=make({'data-color-verbs-control':'working-verbs-open'})
  verbs.children.set('[data-color-verbs-control="working-verbs-open"]',[edit])
  const panel=make({'data-working-verbs-settings-panel':''})
  const thinking=Object.assign(make({'data-color-verbs-control':'working-verbs-list','data-color-verbs-action':'thinking'}),{value:'old thinking list'})
  const running=Object.assign(make({'data-color-verbs-control':'working-verbs-list','data-color-verbs-action':'running'}),{value:'old running list'})
  const working=Object.assign(make({'data-color-verbs-control':'working-verbs-list','data-color-verbs-action':'working'}),{value:'old working list'})
  const resetVerbs=make({'data-color-verbs-control':'working-verbs-reset'})
  panel.children.set('[data-color-verbs-control]',[thinking,running,working,resetVerbs])
  edit.click=()=>{showPanel=true;active=edit}
  const window={page:page as unknown as Document,current:()=>true,openSettings:async()=>{active=verbs;return 'applied' as const},frame:async()=>{}}
  return {window,colorInput,customName,resetTool,resetAll,details,edit,thinking,running,working,resetVerbs,focused:()=>active}
}

test('mounted editor handoffs focus exact named controls without writing their existing values', async () => {
  const f=fixture(), signal=new AbortController().signal
  const setColor={kind:'tool-color-set' as const,tool:'read',color:'#112233'}
  const color=await applyMountedColorVerbsSettings(setColor,signal,f.window)
  assert.deepEqual(color,{...setColor,status:'pending',result:{handoff:true}})
  assert.equal(f.focused(),f.colorInput)
  assert.equal(f.colorInput.value,'#abcdef')
  assert.equal(f.details.open,true)

  const custom={kind:'tool-color-set' as const,tool:'mcp__new',color:'#010203'}
  const customHandoff=await applyMountedColorVerbsSettings(custom,signal,f.window)
  assert.equal(customHandoff.status,'pending')
  assert.equal(f.focused(),f.customName)
  assert.equal(f.customName.value,'existing draft')
  const reset={kind:'tool-color-reset' as const,tool:'mcp__example'}
  assert.deepEqual(await applyMountedColorVerbsSettings(reset,signal,f.window),{...reset,status:'pending',result:{handoff:true}})
  assert.equal(f.focused(),f.resetTool)
  const resetAll={kind:'tool-color-reset-all' as const}
  assert.deepEqual(await applyMountedColorVerbsSettings(resetAll,signal,f.window),{...resetAll,status:'pending',result:{handoff:true}})
  assert.equal(f.focused(),f.resetAll)

  const running={kind:'working-verbs-set' as const,action:'running' as const,text:'Sprinting'}
  const verbs=await applyMountedColorVerbsSettings(running,signal,f.window)
  assert.deepEqual(verbs,{...running,status:'pending',result:{handoff:true}})
  assert.equal(f.focused(),f.running)
  assert.equal(f.running.value,'old running list')
  const resetVerbs={kind:'working-verbs-reset' as const}
  assert.deepEqual(await applyMountedColorVerbsSettings(resetVerbs,signal,f.window),{...resetVerbs,status:'pending',result:{handoff:true}})
  assert.equal(f.focused(),f.resetVerbs)
})

test('a blocked native input stays untouched and cannot claim a focused handoff', async () => {
  const f=fixture(), signal=new AbortController().signal
  const busy=Object.assign(f.customName,{matches:(selector:string)=>selector==='input,textarea,[contenteditable="true"]'})
  Object.defineProperty(f.window.page,'activeElement',{configurable:true,value:busy})
  const action={kind:'working-verbs-set' as const,action:'thinking' as const,text:'Pondering'}
  const receipt=await applyMountedColorVerbsSettings(action,signal,{...f.window,openSettings:async()=> 'pending' as const})
  assert.deepEqual(receipt,{...action,status:'pending'})
  assert.equal(isColorVerbsReceipt(receipt),true)
})
