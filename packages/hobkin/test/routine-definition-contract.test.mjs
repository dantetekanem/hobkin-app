import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseRoutineDefinitionArgs, isRoutineDefinitionAction, matchesRoutineDefinitionReceipt } from '../src/cli/routine-definition-contract.mjs';
const broken = 'broken:' + 'a'.repeat(64);
for (const [args, op, id, status] of [
  [['draft'], 'draft', null, 'unsent'],
  [['draft','--template','one-template'], 'template', 'one-template', 'unsent'],
  [['draft','--repair',broken], 'repair', broken, 'unsent'],
  [['delete','one'], 'delete', 'one', 'confirmation-required'],
  [['delete','one','--confirm'], 'confirm','one','human-handoff'],
  [['delete','one','--cancel'], 'cancel','one','cancelled'],
]) test(`definition ${op} has an exact bounded request and receipt`, () => {
  const {action,json} = parseRoutineDefinitionArgs([...args,'--json']);
  assert.equal(json,true);
  assert.deepEqual(action,{kind:'routine-definition',op,...(id === null ? {} : {id})});
  assert.ok(isRoutineDefinitionAction(action));
  assert.equal(matchesRoutineDefinitionReceipt(action,{op,id,status}),true);
  assert.equal(matchesRoutineDefinitionReceipt(action,{op,id,status:'deleted'}),false);
  assert.equal(matchesRoutineDefinitionReceipt(action,{op,id:'different',status}),false);
  assert.equal(matchesRoutineDefinitionReceipt(action,{op,id,status,body:'private'}),false);
  assert.equal(isRoutineDefinitionAction({...action,force:true}),false);
});
test('reject ambiguous modes, raw paths and force flags', () => {
  for (const args of [['draft','--send'],['draft','--template','a','--repair',broken],['draft','--repair','/tmp/daily/a.md'],['draft','--repair','known'],['delete','a','--force'],['delete','a','--confirm','--cancel'],['delete',broken],['delete','../a'],['delete','a','--json','--json']]) assert.throws(() => parseRoutineDefinitionArgs(args), /Usage/);
});
