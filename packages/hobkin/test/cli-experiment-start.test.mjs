import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Readable } from 'node:stream';
import { parseExperimentStart } from '../src/cli/experiment-start.mjs';
import { isChatWindowAction, matchesChatWindow } from '../src/cli/chat-window-contract.mjs';
const args=['abcdef01','--from-run','hobkin:abcdef01:2','--project','app','--goal-file','-','--worktree','/fixture/linked','--json'];
const parse=(goal,words=args)=>parseExperimentStart(words,Readable.from([Buffer.from(goal)]));
test('the experiment CLI reads exact bounded ordinary words and accepts only the named action',async()=>{
  const task='Keep this\nexact.\n';const {action,json}=await parse(task);assert.equal(json,true);assert.equal(action.task,task);assert.ok(isChatWindowAction(action));
  for(const invalid of ['',' /autoresearch resume','x'.repeat(8193),'hidden\u202e','a\u0000b'])await assert.rejects(parse(invalid));
  for(const invalid of [[...args,'--project','other'],[...args,'--approve'],args.map(x=>x==='/fixture/linked'?'relative':x)])await assert.rejects(parse(task,invalid));
});
test('an experiment receipt cannot change the original planning run, explicit project or worktree',async()=>{
  const {action}=await parse('Exact');const view={screen:'chat',revision:0,visible:true,focus:null,overlay:null,selection:null,chat:{op:action.op,target:action.target,state:{hasText:false,writable:true,editor:false,slashVisible:false,images:[],quotes:[],kept:[],context:null,problemPresent:false},commands:null,handoff:'start-in-window',chosen:null,transcript:null,noEffect:true,experiment:{fromRun:action.fromRun,project:action.project,cwd:action.worktree,revision:'a'.repeat(40)}}};
  assert.ok(matchesChatWindow(action,view));
  for(const difference of [{fromRun:'hobkin:abcdef01:3'},{project:'other'},{cwd:'/fixture/main'}])assert.equal(matchesChatWindow(action,{...view,chat:{...view.chat,experiment:{...view.chat.experiment,...difference}}}),false);
  assert.equal(matchesChatWindow(action,{...view,chat:{...view.chat,noEffect:false}}),false);
});
