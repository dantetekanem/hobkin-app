import assert from 'node:assert/strict';
import test from 'node:test';
import { isUiDriveGoalWindowAction, isGoalWindowReceipt, matchesGoalWindowReceipt, parseOpenGoalArgs } from '../src/cli/work/goal-window-contract.mjs';

test('goal navigation requires exact project and goal; planner receipt includes actual linked durable ID only',()=>{
  const {action,json}=parseOpenGoalArgs(['project','demo','--goal','0aa0bb','--planner','--json']);
  assert.equal(json,true);
  assert.deepEqual(action,{kind:'open-goal-window',screen:'project',project:'demo',goal:'0aa0bb',planner:true});
  const receipt={screen:'project',project:'demo',goal:'0aa0bb',planner:'a1b2c3d4'};
  assert.ok(matchesGoalWindowReceipt(action,receipt));
  assert.ok(!matchesGoalWindowReceipt(action,{...receipt,goal:'0aa0bc'}));
  assert.ok(!matchesGoalWindowReceipt(action,{...receipt,project:'different'}));
  assert.ok(!isGoalWindowReceipt({...receipt,planner:true}));
  assert.ok(!matchesGoalWindowReceipt(action,{screen:'project',project:'demo',goal:'0aa0bb'}));
  assert.ok(!isUiDriveGoalWindowAction({...action,planner:'a1b2c3d4'}));
  assert.ok(!isUiDriveGoalWindowAction({...action,goal:'same title'}));
  assert.ok(!isGoalWindowReceipt({...receipt,run:'forged'}));
  for(const args of [['project','demo','--planner'],['project','demo','--goal','0aa0bb','--goal','0aa0bc'],['project','../demo','--goal','0aa0bb'],['project','demo','--goal','0aa0bb','--section','queue']]) assert.throws(()=>parseOpenGoalArgs(args));
});
