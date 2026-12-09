import assert from 'node:assert/strict'
import { test } from 'node:test'
import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { WebSocket } from 'ws'
import type { BackupEntry } from '#shared/backup/types.ts'
import type { UiDriveAction } from '#shared/protocol/ui-drive.ts'
import { isUiDriveAction } from '#shared/protocol/ui-drive.ts'
import { UiDrive } from '../../host/src/ui-drive.ts'
import { parseUiDrive, runUiDrive } from '../../packages/hobkin/src/cli/ui-drive.mjs'
import { driveMountedBackup, mountedBackupTiles } from '../src/features/settings/backup-window.ts'
import { createUiDrive, type UiDriveObservation } from '../src/app/ui-drive.ts'
import { mountedPage } from './mounted-page-fixture.ts'

const entry: BackupEntry = {name:'hobkin-backup-2026-01-24T11-22-33.zip',at:1,bytes:100,identity:'a'.repeat(64),recoveryRevision:'b'.repeat(64)}

test('public backup navigation observes exact native dialog and cancels only empty matching selection', {timeout: 10000}, async t => {
  const fixture=mountedPage(), page=fixture.document
  fixture.mount('settings')
  const main=page.querySelector('[data-active-canvas-screen]')!
  const root=Object.assign(fixture.element({settingsRoot:''}),{scrollTop:0}), tile=fixture.element()
  tile.attrs.set('aria-label','Backup');tile.parentElement=root;root.parentElement=fixture.content()
  root.querySelectorAll=s=>s==='section[aria-label]'?[tile]:[]
  const query=page.querySelector.bind(page)
  Object.defineProperty(page,'querySelector',{value:(s:string)=>s==='[data-active-canvas-screen="settings"]' && fixture.mounted()==='settings'?main:query(s)})
  const queryAll=main.querySelectorAll.bind(main)
  Object.defineProperty(main,'querySelectorAll',{value:(s:string)=>s==='[data-canvas-screen="settings"] > [data-ui-drive-content="settings"] > [data-settings-root]'?[root]:queryAll(s)})
  let replacement=false, forged=false
  const otherTile=fixture.element();otherTile.attrs.set('aria-label','Backup');otherTile.parentElement=root
  root.querySelectorAll=s=>s==='section[aria-label]'?[replacement?otherTile:tile]:[]
  let selected:BackupEntry|null=null, draft='', inventory=[entry], reads=0, selects=0, cancels=0, cover=false, race=false, ownerRace=false
  let onRoute=()=>{}
  const observe=():UiDriveObservation=>({screen:fixture.mounted(),routeKey:fixture.mounted(),visible:true,owner:fixture.content(),focus:null,overlay:selected||cover?'dialog':null,overlayStack:selected||cover?['dialog']:[],selection:null,controls:[]})
  mountedBackupTiles.set(tile as unknown as HTMLElement,{
    owner:'tile-fixture',
    selected:()=>selected,
    select: item=>{selects++;selected=item;const panel=fixture.overlayStack('dialog')[0]!;Object.assign(panel.dataset,{backupDialogOwner:'tile-fixture',backupDialogName:item.name,backupDialogIdentity:item.identity,backupDialogRevision:item.recoveryRevision});return true},
    cancel:()=>{if(draft)return false;cancels++;selected=null;fixture.overlayStack();return true},
  })
  fixture.mount('home')
  const mounted=createUiDrive({observe,currentScreen:fixture.mounted,currentRoute:fixture.mounted,navigate:()=>{},subscribeView:changed=>{onRoute=changed;return ()=>{}},wait:async()=>{},driveBackup:(action,allow)=>driveMountedBackup(action,page,async()=>{reads++; if(ownerRace)replacement=true; if(race&&reads%2===0)inventory=[{...entry,identity:'c'.repeat(64)}];return inventory},allow,()=>true,()=>true,()=>{fixture.mount('settings');root.parentElement=fixture.content();onRoute()},observe,async()=>assert.fail('expected synchronous fixture commit'))})
  const home=realpathSync(mkdtempSync(join(tmpdir(),'backup-window-fixture-')))
  mkdirSync(join(home,'client'));writeFileSync(join(home,'client','host.json'),JSON.stringify({port:1234,token:'fixture-only-token'}))
  const host=new UiDrive({root:home,captureEpoch:()=> 'fixture'})
  const socket=Object.assign(new EventEmitter(),{OPEN:1,readyState:1,send:(raw:string)=>{const req=JSON.parse(raw);void mounted.run(req.action).then(result=>{const receipt={type:'ui-receipt',id:req.id,...result};if(forged&&result.ok)Object.assign(receipt,{view:{...result.view,backupWindow:{...result.view.backupWindow,identity:'d'.repeat(64)}}});host.receipt(socket,receipt,JSON.stringify(receipt))})}}) as unknown as WebSocket
  host.open(socket,'/?ui=1')
  t.after(()=>{mounted.dispose();host.close();rmSync(home,{recursive:true,force:true})})
  const fetchFixture=(async (_url,options)=>{const {action}=JSON.parse(String(options?.body)) as {action:UiDriveAction}; assert.ok(isUiDriveAction(action)); const result=await host.run(action,home);return new Response(JSON.stringify(result),{status:result.ok?200:409})}) as typeof fetch
  const open=(...args:string[])=>{const parsed=parseUiDrive('open',['backup',entry.name,'--identity',entry.identity!,...args,'--json']);assert.ok('action' in parsed);return runUiDrive(home,parsed,fetchFixture).then(JSON.parse)}
  assert.throws(()=>parseUiDrive('open',['backup',entry.name,'--identity','x']))
  assert.throws(()=>parseUiDrive('open',['backup',entry.name,'--identity',entry.identity!,'--typed','restore']))
  assert.equal((await open()).view.backupWindow.status,'awaiting-user')
  const ordinary=await mounted.run({kind:'state'});assert.ok(ordinary.ok && !Object.hasOwn(ordinary.view,'backupWindow'))
  draft='human confirmation'
  assert.equal((await open()).view.backupWindow.status,'awaiting-user')
  assert.equal(selects,1)
  await assert.rejects(open('--cancel'),/available/i)
  assert.equal(draft,'human confirmation')
  assert.equal(cancels,0)
  draft=''
  assert.equal((await open('--cancel')).view.backupWindow.status,'cancelled')
  await assert.rejects(open('--cancel'),/available/i)
  cover=true;fixture.overlayStack('dialog');await assert.rejects(open(),/available/i);cover=false;fixture.overlayStack()
  inventory=[{...entry,identity:'c'.repeat(64)}];await assert.rejects(open(),/available/i)
  inventory=[entry];ownerRace=true;await assert.rejects(open(),/available/i);ownerRace=false;replacement=false
  forged=true;await assert.rejects(open(),/invalid/i);forged=false
  await open('--cancel')
  inventory=[entry];race=true;reads=0;await assert.rejects(open(),/available/i)
  assert.equal(selects,3)
  assert.equal(cancels,2)
})
