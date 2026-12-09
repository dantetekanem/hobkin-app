import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parseOpenProjectArgs,matchesProjectWindowReceipt,isUiDriveProjectWindowAction} from '../src/cli/work/project-window-contract.mjs';
import {parseWorkProjectDetail} from '../src/cli/work/project-detail.mjs';
test('exact World/project navigation and read-only project show grammar',()=>{
  const {action}=parseOpenProjectArgs(['world','--island','island-1','--worker','run-123','--started-at','2026-01-01T00:00:00.000Z']);
  const {kind,...receipt}=action;
  assert(matchesProjectWindowReceipt(action,receipt));
  assert(!matchesProjectWindowReceipt(action,{...receipt,startedAt:'2026-01-01T00:00:01.000Z'}));
  assert.throws(()=>parseOpenProjectArgs(['world','--worker','run-123']));
  assert.throws(()=>parseOpenProjectArgs(['project','Sample Name']));
  assert(!isUiDriveProjectWindowAction({...action,run:true}));
  assert.deepEqual(parseOpenProjectArgs(['project','island-1','--section','goals']).action,{kind:'open-project-window',screen:'project',project:'island-1',section:'goals'});
  assert.deepEqual(parseWorkProjectDetail(['project','show','island-1']),{project:'island-1'});
  assert.throws(()=>parseWorkProjectDetail(['project','show','island-1','--take']));
});

test('only project review/PR offers admit a native focus handoff and exact receipt',()=>{
  const {action}=parseOpenProjectArgs(['project','island-1','--section','waiting','--inspect']);
  const ref='11111111-1111-4111-8111-111111111111',row='island-1:item',target='change:island-1:item';
  const {kind,...destination}=action;
  assert(matchesProjectWindowReceipt(action,{...destination,offers:[{ref,row,target}]}));
  assert(!matchesProjectWindowReceipt(action,{...destination,offers:[{ref,row,target:'change:other:item'}]}));
  assert(!matchesProjectWindowReceipt(action,{...destination,offers:[{ref,row,target},{ref:'22222222-2222-4222-8222-222222222222',row,target}]}));
  const follow=parseOpenProjectArgs(['project','island-1','--section','waiting','--follow',ref,'--row',row,'--target',target]).action;
  const {kind:_kind,...followDestination}=follow;
  assert(matchesProjectWindowReceipt(follow,{...followDestination,handoff:{ref,row,target}}));
  assert(!matchesProjectWindowReceipt(follow,{...followDestination,handoff:{ref,row:'island-1:other',target:'change:island-1:other'}}));
  assert.throws(()=>parseOpenProjectArgs(['project','island-1','--section','queue','--inspect']));
  assert.throws(()=>parseOpenProjectArgs(['project','island-1','--section','waiting','--follow',ref,'--row',row]));
  assert.throws(()=>parseOpenProjectArgs(['project','island-1','--section','readiness','--follow',ref,'--row','proofs','--target','https://example.com/any']));
});
