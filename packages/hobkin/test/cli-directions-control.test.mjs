import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { directionsRequest, runDirectionsControl } from '../src/cli/directions-control.mjs';

test('closed direction grammar accepts only current-version stdin writes', () => {
  assert.deepEqual(directionsRequest(['get']), {op:'get'});
  assert.deepEqual(directionsRequest(['set','--if-version','missing','--file','-']), {op:'set',version:'missing'});
  for (const args of [['set','--if-version','latest','--file','-'],['set','--if-version','missing','--file','AGENTS.md'],['get','other'],['set','--file','-','--if-version','missing']]) assert.throws(()=>directionsRequest(args), /Invalid directions operation/);
});
test('agent callers rejected before stdin or selected home is touched', async () => {
  for(const key of ['HOBKIN_TURN','HOBKIN_RUN','HOBKIN_SCHEDULE_TOKEN','HOBKIN_RUN_KIND']) await assert.rejects(runDirectionsControl('not-a-home',['get'],{env:{[key]:'synthetic'}}),/only available to the user/);
});
test('bounded stdin refuses oversized and malformed UTF-8 before any transport', async () => {
  for(const data of [Buffer.alloc(65537),Buffer.from([0xff])]) await assert.rejects(runDirectionsControl('not-a-home',['set','--if-version','missing','--file','-'],{env:{},stdin:Readable.from([data])}), /Nothing was sent/);
});
