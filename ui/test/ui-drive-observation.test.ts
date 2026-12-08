import { expect, test } from 'bun:test'
import { observedControls, observedOverlays } from '../src/app/ui-drive-observation.ts'
import { createUiDrive, type UiDriveObservation } from '../src/app/ui-drive.ts'

function node(attrs: Record<string, string>, options: {visible?: boolean; hit?: boolean; z?: number; parent?: HTMLElement; checked?: boolean; indeterminate?: boolean} = {}) {
  return {
    attrs, options, parentElement: options.parent ?? null,
    getAttribute: (name: string) => attrs[name] ?? null,
    hasAttribute: (name: string) => name in attrs,
    matches: (selector: string) => selector === 'input[type="checkbox"]' ? 'checkbox' === attrs.type : selector === ':disabled' ? 'disabled' in attrs : false,
    checked: options.checked,
    indeterminate: options.indeterminate,
    ownerDocument: {defaultView: {getComputedStyle: () => ({zIndex: String(options.z ?? 0)})}},
  } as unknown as HTMLElement
}
const drawn = (element: HTMLElement | null | undefined): element is HTMLElement => Boolean(element && (element as unknown as {options: {visible?: boolean}}).options.visible !== false)
const reachable = (element: HTMLElement) => (element as unknown as {options: {hit?: boolean}}).options.hit !== false
const scope = (nodes: HTMLElement[]) => ({querySelectorAll: () => nodes}) as unknown as HTMLElement

test('observes reviewed presentation control states only, including disabled and mixed', () => {
  const controls = [
    node({'data-ui-drive-control':'reports-kind-all', 'aria-checked':'mixed', role:'checkbox'}),
    node({'data-ui-drive-control':'reports-kind-scheduled', disabled:'', type:'checkbox'}, {checked:true, indeterminate:false}),
    node({'data-ui-drive-control':'reports-kind-done'}, {visible:false}),
    node({'data-ui-drive-control':'report-full','aria-expanded':'true', role:'button',disabled:''}, {hit:false}),
    node({'data-ui-drive-control':'private-or-unreviewed', 'aria-checked':'true'}),
  ]
  expect(observedControls(scope(controls), drawn, reachable).states).toEqual([
    {id:'reports-kind-all', enabled:true, checked:'mixed'},
    {id:'reports-kind-scheduled', enabled:false, checked:true},
  ])
})

test('only opened reviewed overlay markers, in visual stacking order', () => {
  const overlays = [
    node({'data-ui-drive-overlay':'menu','data-open':''}, {z:50}),
    node({'data-ui-drive-overlay':'veil'}, {z:10}),
    node({'data-ui-drive-overlay':'dialog','data-open':''}, {z:50}),
    node({'data-ui-drive-overlay':'popover','data-closed':''}, {z:90}),
    node({'data-ui-drive-overlay':'private-or-unreviewed'}, {z:100}),
    node({'data-ui-drive-overlay':'spotlight'}, {visible:false,z:50}),
  ]
  expect(observedOverlays(scope(overlays), drawn).stack).toEqual(['veil','menu','dialog'])
})

test('nested portal local z-index never escapes the parent layer', () => {
  const parent = node({'data-ui-drive-overlay':'menu','data-open':''}, {z:10})
  const child = node({'data-ui-drive-overlay':'submenu','data-open':''}, {z:200,parent})
  const dialog = node({'data-ui-drive-overlay':'dialog','data-open':''}, {z:50})
  expect(observedOverlays(scope([dialog,parent,child]), drawn).stack).toEqual(['menu','submenu','dialog'])
})

test('read-only control state revisions revoke old refs; overlay masks all background observation', async () => {
  let observation: UiDriveObservation = {screen:'reports', owner:{}, visible:true, focus:'screen', overlay:null,
    overlayStack:[], selectedTab:'reports', selection:'reports:private-entity', selectedEntity:{kind:'report',id:'private-entity'},
    controlStates:[{id:'report-full',enabled:true,expanded:false}], focusedControl:'report-full',
    controls:[{key:'work',owner:{},role:'button',label:'Work',disabled:false}]}
  const drive = createUiDrive({observe:()=>observation,currentScreen:()=>observation.screen,navigate:()=>{},subscribeView:()=>()=>{},wait:async()=>{}})
  const first = await drive.run({kind:'read'})
  if (!first.ok) throw new Error('Expected view')
  expect(first.view.selectedEntity).toEqual({kind:'report',id:first.view.selection!})
  expect(first.view.selection).not.toContain('private-entity')
  expect(first.view.controls?.length).toBe(1)
  const ref = first.view.controls![0]!.ref
  observation = {...observation,controlStates:[{id:'report-full',enabled:true,expanded:true}]}
  expect(await drive.run({kind:'read',within:ref})).toMatchObject({ok:false,error:{code:'stale'}})
  observation = {...observation,overlayStack:['dialog']}
  const protectedRead = await drive.run({kind:'read'})
  if (!protectedRead.ok) throw new Error('Expected view')
  expect(protectedRead.view).toMatchObject({selection:null,overlayStack:['dialog'],controls:[]})
  expect(protectedRead.view.selectedEntity).toBeUndefined()
  expect(protectedRead.view.selectedTab).toBeUndefined()
  expect(protectedRead.view.controlStates).toBeUndefined()
  expect(protectedRead.view.focusedControl).toBeUndefined()
  expect(await drive.run({kind:'open',screen:'work'})).toMatchObject({ok:false,error:{code:'unavailable'}})
  drive.dispose()
})
