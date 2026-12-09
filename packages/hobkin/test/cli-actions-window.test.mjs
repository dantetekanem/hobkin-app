import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseUiDrive } from '../src/cli/ui-drive.mjs';
import { isActionWindowAction, matchesActionWindow } from '../src/cli/action-window-contract.mjs';

test('Action Items use a closed exact-ID grammar (not a command proxy)', () => {
  assert.deepEqual(parseUiDrive('actions',['list']),{action:{kind:'actions-window',op:'list'},json:false});
  assert.deepEqual(parseUiDrive('open',['actions','--item','waiting:asks:demo','--json']),{action:{kind:'actions-window',op:'open',id:'waiting:asks:demo'},json:true});
  assert.throws(()=>parseUiDrive('actions',['show','same','--command','decision.answer']));
  assert.equal(isActionWindowAction({kind:'actions-window',op:'show',id:'same',value:'run'}),false);
});

test('receipts cannot substitute a similarly titled row, claim a live answer or include sample data', () => {
  const row={id:'a',kind:'question',source:'decision',target:'a',status:'waiting',title:'Same title',from:'fixture',question:'Same question?',detail:'',references:{kind:'routine',id:'r'},review:false,links:[],choices:[{value:'yes',label:'Yes'}],typed:true,dismiss:true,localTest:false,discuss:true};
  const view={screen:'actions',revision:0,visible:true,focus:null,overlay:null,overlayStack:[],selection:null,actionItems:{op:'show',rows:[row]}};
  assert.equal(matchesActionWindow({kind:'actions-window',op:'show',id:'a'},view),true);
  assert.equal(matchesActionWindow({kind:'actions-window',op:'show',id:'b'},view),false);
  assert.equal(matchesActionWindow({kind:'actions-window',op:'show',id:'a'},{...view,actionItems:{op:'show',rows:[{...row,status:'answered'}]}}),false);
});

import {parseDecisionOperator} from '../src/cli/decision-operator-contract.mjs';
import {acceptedActionDelivery,beginActionSelection,finishActionSelection,actionSelection,actionSelectionNotices} from '../src/cli/action-dismissal.mjs';
import {carryOutAnswer} from '../src/cli/answer.mjs';
import {fileDecision} from '../src/cli/decisions.mjs';
import {initialize} from '../src/cli/config.mjs';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

test('local preview grammar and receipt require actual eligible card, guide path and focused guide',()=>{
  const action=parseUiDrive('actions',['local-test','deploy','--guide','2']).action;
  assert.deepEqual(action,{kind:'actions-window',op:'local-test',id:'deploy',part:'guide-2'});
  assert.throws(()=>parseUiDrive('actions',['local-test','deploy','--command','start']));
  assert.throws(()=>parseUiDrive('actions',['local-test','deploy','--guide','3']));
  const row={id:'deploy',kind:'approval',source:'decision',target:'deploy',status:'waiting',title:'Deploy?',from:'fixture',question:'Deploy?',detail:'',references:{kind:'deploy',slug:'rpsleague'},review:false,links:[],choices:[{value:'yes',label:'Deploy'}],typed:true,dismiss:true,localTest:true,discuss:true};
  const view={screen:'actions',revision:0,visible:true,focus:null,overlay:null,overlayStack:[],selection:null,actionItems:{op:'local-test',rows:[row],preview:{status:'ready',repo:'/fixture',head:'a'.repeat(40),candidate:'b'.repeat(40),dirty:true,guides:[{label:'Prepare',path:'/fixture/prep.md'},{label:'Walk',path:'/fixture/walk.md'}],focusedGuide:2}}};
  assert.equal(matchesActionWindow(action,view),true);
  assert.equal(matchesActionWindow(action,{...view,actionItems:{...view.actionItems,preview:{...view.actionItems.preview,focusedGuide:1}}}),false);
  assert.equal(matchesActionWindow(action,{...view,actionItems:{...view.actionItems,rows:[{...row,localTest:false}]}}),false);
  const back=parseUiDrive('actions',['local-test','deploy','--back']).action;
  assert.equal(matchesActionWindow(back,{...view,actionItems:{...view.actionItems,preview:{status:'closed'}}}),true);
});

test('a real persisted action selection records exact accepted message/queue and failed dispatch keeps one durable fallback',async t=>{
  const root=mkdtempSync(join(tmpdir(),'action-receipt-fixture-'));t.after(()=>rmSync(root,{recursive:true,force:true}));initialize(root,{cwd:root});
  const {id}=fileDecision(root,{from:'fixture',question:'Harmless fixture?',choices:[{value:'yes',label:'Yes'},{value:'no',label:'No'}],answerTo:{kind:'chat'}});
  beginActionSelection(root,{id,title:'Fixture',choice:'Yes'},Date.now());
  let heard=null,delivery;
  const result=await carryOutAnswer(root,id,{value:'yes',deliverMain:async(card,text)=>{heard=[card.id,text];return {id:'fixture-message',queued:true}},recordDelivery:value=>{delivery=value}});
  assert.deepEqual(heard,[id,'Yes']);assert.equal(result.ok,true);
  assert.deepEqual(delivery,{recipient:'main',message:'fixture-message',status:'queued'});
  finishActionSelection(root,id,'completed',delivery);
  assert.deepEqual(actionSelection(root,id).delivery,delivery);
  assert.equal(actionSelectionNotices(root).length,0);
  const missing='failed-card';beginActionSelection(root,{id:missing,title:'Fixture',choice:'No'},Date.now());finishActionSelection(root,missing,'unknown');
  assert.equal(actionSelectionNotices(root).filter(n=>n.id===`notice:action-answer:${missing}`).length,1);
  assert.throws(()=>acceptedActionDelivery({queued:true}));
  assert.equal(parseDecisionOperator(['answer',id,'--typed','Fixture only','--ref','a'.repeat(64)]).request.answer.typed,'Fixture only');
});

test('linked controls are explicit human handoff, not execution or opening an external URL',()=>{
  const action=parseUiDrive('actions',['review','a']).action;
  const row={id:'a',kind:'merge',source:'decision',target:'a',status:'waiting',title:'Review?',from:'fixture',question:'Review?',detail:'',references:{kind:'merge',slug:'fixture',item:'one',head:'abc123',review:'change:fixture:one'},review:true,links:[{label:'PR',url:'https://example.invalid/pull/1'}],choices:[{value:'yes',label:'Yes'}],typed:true,dismiss:true,localTest:false,discuss:true};
  const view={screen:'actions',revision:0,visible:true,focus:null,overlay:null,overlayStack:[],selection:null,actionItems:{op:'review',rows:[row],handoff:{status:'human-handoff',kind:'review'}}};
  assert.equal(matchesActionWindow(action,view),true);
  assert.equal(matchesActionWindow(action,{...view,actionItems:{...view.actionItems,handoff:{status:'opened',kind:'review'}}}),false);
  const link=parseUiDrive('actions',['link','a','1']).action;
  assert.equal(matchesActionWindow(link,{...view,actionItems:{...view.actionItems,op:'link',handoff:{status:'human-handoff',kind:'link',ordinal:1}}}),true);
  assert.throws(()=>parseUiDrive('actions',['link','a','https://example.invalid/pull/1']));
});
