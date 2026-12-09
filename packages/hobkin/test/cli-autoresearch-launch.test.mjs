import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { parseAutoresearchLaunch } from '../src/cli/autoresearch-launch.mjs';
import { matchesAutoresearchLaunch } from '../src/cli/autoresearch-launch-contract.mjs';
import { parseUiDrive } from '../src/cli/ui-drive.mjs';

test('discuss is Home only, project takes bounded ordinary goal, and no machine or approval flag exists', async () => {
  assert.deepEqual(await parseAutoresearchLaunch(['--discuss','--tier','mid']), {action:{kind:'autoresearch-launch',project:null,tier:'mid',goal:null},json:false});
  const project = await parseAutoresearchLaunch(['--project','app_v2','--tier','high','--goal-file','-','--json'],Readable.from(['Reduce build time\nwhile preserving tests.']));
  assert.deepEqual(project,{action:{kind:'autoresearch-launch',project:'app_v2',tier:'high',goal:'Reduce build time\nwhile preserving tests.'},json:true});
  for(const args of [ ['--discuss','--project','app','--tier','fast'], ['--project','app','--tier','fast'],['--discuss','--tier','claude'],['--discuss','--tier','mid','--machine','remote'],['--discuss','--tier','mid','--approved'] ]) await assert.rejects(parseAutoresearchLaunch(args),/Invalid autoresearch/);
  await assert.rejects(parseAutoresearchLaunch(['--project','app','--tier','fast','--goal-file','-'],Readable.from(['/command'])),/Invalid autoresearch/);
  const view={screen:'autoresearch-launch',revision:1,visible:true,focus:null,overlay:'dialog',selection:null,autoresearchLaunch:{project:'app_v2',tier:'high',cwd:'/checkout'}};
  assert.equal(matchesAutoresearchLaunch(project.action,view),true);
  assert.equal(matchesAutoresearchLaunch(project.action,{...view,autoresearchLaunch:{...view.autoresearchLaunch,project:null,cwd:'~'}}),false);
  assert.deepEqual(parseUiDrive('open',['autoresearch','a1b2c3d4']).action,{kind:'shell',op:'open-target',target:'agent',id:'durable:a1b2c3d4',detail:{kind:'autoresearch-dashboard',id:'dashboard'}});
});

test('public main prepares exact launch in the selected home and reports missing extension without start', async t => {
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const { main } = await import('../src/cli/main.mjs');
  const root=realpathSync(mkdtempSync(join(tmpdir(),'ar-launch-cli-')));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  mkdirSync(join(root,'client'));writeFileSync(join(root,'client','host.json'),JSON.stringify({port:22222,token:'fixture-secret'}));
  const original=globalThis.fetch;const calls=[];
  let unavailable=false;
  globalThis.fetch=async (_url, options)=>{
    const {action}=JSON.parse(options.body); calls.push(action);
    if(unavailable)return new Response(JSON.stringify({ok:false,error:{code:'autoresearch-extension-unavailable',message:'extension unavailable'}}),{status:503});
    return Response.json({ok:true,windowId:'fixture-window',home:root,view:{screen:'autoresearch-launch',revision:1,visible:true,focus:null,overlay:'dialog',selection:null,autoresearchLaunch:{project:action.project,tier:action.tier,cwd:action.project?'/checkout':'~'}}});
  };
  try {
    let output='';const writer={write(text){output+=text;}};
    assert.equal(await main(['autoresearch','new','--discuss','--tier','fast','--home',root],writer),0);
    assert.match(output,/Native Start focused. Nothing has started/);assert.equal(calls[0].project,null);
    const goal=join(root,'goal.txt');writeFileSync(goal,'Compare timings.');
    unavailable=true;
    await assert.rejects(main(['autoresearch','new','--project','exact','--tier','high','--goal-file',goal,'--home',root],writer),/extension available in this checkout/);
    assert.deepEqual(calls,[{kind:'autoresearch-launch',project:null,tier:'fast',goal:null},{kind:'autoresearch-launch',project:'exact',tier:'high',goal:'Compare timings.'}]);
  } finally { globalThis.fetch=original; }
});
