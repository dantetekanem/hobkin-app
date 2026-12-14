import assert from 'node:assert/strict';
import {test} from 'node:test';
import {parseUiDrive} from '../src/cli/ui-drive.mjs';

test('skills use an exact scoped native action, never generic input',()=>{
  assert.deepEqual(parseUiDrive('open',['skills','--skill','/fixture/alpha/SKILL.md','--json']),{action:{kind:'skills-drive',op:'open-detail',path:'/fixture/alpha/SKILL.md'},json:true});
  assert.equal(parseUiDrive('skills',['show','/fixture/alpha/SKILL.md']).action.op,'show');
  assert.throws(()=>parseUiDrive('skills',['enable','/fixture/alpha/SKILL.md']));
  assert.throws(()=>parseUiDrive('skills',['show','alpha','--run']));
  assert.deepEqual(parseUiDrive('skills',['search','alpha']),{action:{kind:'skills-drive',op:'search',query:'alpha'},json:false});
});

 test('all public B34 families are closed native routes; singular skill and legacy memory remain separate',()=>{
  assert.equal(parseUiDrive('extensions',['list']).action.kind,'extensions-drive');
  assert.equal(parseUiDrive('open',['memory','--kind','project']).action.kind,'memory-drive');
  assert.equal(parseUiDrive('memory',['now','show']).action.kind,'memory-now-drive');
  assert.throws(()=>parseUiDrive('skills',['show','/fixture/alpha/SKILL.md','--version','0'.repeat(64)]));
  assert.throws(()=>parseUiDrive('extensions',['install','npm:sample']));
  assert.throws(()=>parseUiDrive('memory',['keep','private-name']));
});
