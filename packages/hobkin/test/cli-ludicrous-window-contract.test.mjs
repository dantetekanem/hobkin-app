import assert from 'node:assert/strict';
import {test} from 'node:test';
import {isUiDriveLudicrousAction, isLudicrousReceipt, isUiDriveLudicrousView, parseOpenLudicrousArgs, projectLudicrousWindowView} from '../src/cli/ludicrous/window-contract.mjs';
const run = '202806230815-alpha';
const action = {kind:'open-ludicrous', run, project:'alpha', phase:'done', source:'run'};
const receipt = {source:'run', run, project:'alpha', phase:'done', result:{url:'https://example.invalid/pr/1', draft:false}};
const view = {screen:'ludicrous', revision:5, visible:true, focus:null, overlay:null, selection:null, overlayStack:[], ludicrous:receipt};

test('closed Ludicrous navigation grammar rejects lifecycle and incompatible selectors', () => {
  assert.deepEqual(parseOpenLudicrousArgs([]),{action:{kind:'open-ludicrous'},json:false});
  assert.deepEqual(parseOpenLudicrousArgs(['--run',run,'--project','alpha','--phase','done','--source','run','--json']),{action,json:true});
  assert.deepEqual(parseOpenLudicrousArgs(['--new-project','--json']),{action:{kind:'open-ludicrous',newProject:'open'},json:true});
  assert.deepEqual(parseOpenLudicrousArgs(['--new-project','--cancel']),{action:{kind:'open-ludicrous',newProject:'cancel'},json:false});
  for (const argv of [['--cancel'],['--new-project','--source','run'],['--new-project','--run',run],['--source','preflight','--run',run],['--source','preflight','--phase','planning'],['--project','../repo'],['--run'],['--run','a','--run','b'],['--json','--json'],['--go'],['--source','history'],['--phase','approved'],['--idea','x'],['--project','alpha\n']]) assert.throws(()=>parseOpenLudicrousArgs(argv), /Invalid open ludicrous/);
  for (const bad of [{...action,approve:true},{...action,source:'preflight'},{...action,run:null},{...action,phase:'go'}]) assert.equal(isUiDriveLudicrousAction(bad),false);
});
test('exact result receipt is closed and request-local, with no protected, token or private evidence', () => {
  assert.deepEqual(projectLudicrousWindowView(action,view,'fixture-token'),view);
  assert.equal(isLudicrousReceipt({source:'preflight',project:null}),true);
  for (const bad of [{...receipt,source:'preflight'}, {...receipt,phase:'building'}, {...receipt,run:undefined}, {...receipt,branch:'private'}, {...receipt,result:{url:'http://example.invalid/pr',draft:true}}, {...receipt,result:{url:'https://user:pass@example.invalid/pr',draft:true}}, {...receipt,result:{url:'https://example.invalid/pr?token=z',draft:true}}]) assert.equal(isLudicrousReceipt(bad), false);
  for (const bad of [{...view,visible:false}, {...view,overlayStack:['dialog']}, {...view,controls:[]}, {...view,ludicrous:{...receipt,run:'different'}}, {...view,ludicrous:{...receipt,project:'beta'}}]) assert.throws(()=>projectLudicrousWindowView(action,bad,'fixture-token'), /Invalid UI Ludicrous receipt/);
  assert.equal(isUiDriveLudicrousView(view),true);
  assert.throws(()=>projectLudicrousWindowView(action,view,'example.invalid'),/Invalid UI Ludicrous receipt/);
});
