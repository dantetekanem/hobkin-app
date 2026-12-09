import assert from 'node:assert/strict';
import { mkdtemp, realpath, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { parseWorkProjectSetup, runWorkProjectSetup } from '../src/cli/work/project-setup.mjs';

async function fixture(t) {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'work-project-cli-')));
  t.after(() => rm(home, {recursive:true,force:true}));
  await mkdir(join(home, 'client'), {mode:0o700});
  const token = 'A'.repeat(43);
  await writeFile(join(home, 'client','host.json'), JSON.stringify({token,port:4242,pid:process.pid}), {mode:0o600});
  return {home,token};
}

test('new-project operator sends only parsed own directions and preview intent to the selected live host', async t => {
  const {home,token} = await fixture(t);
  const path = '/fixture/one';
  const parsed = parseWorkProjectSetup(['project','new',path,'--kind','goal','--wants-file','-']);
  const preview = {ok:true,home,epoch:'fixture',action:'new',path,status:'preview',version:'f'.repeat(64),look:{typed:path,folder:path,found:'folder',git:false,name:'one',known:null,namesake:null},effects:{register:true,initializeGit:true,initialLocalCommit:true,saveDirections:true,requestYolo:false,workEnabled:false,autoPick:false,startsWork:false},blocker:null,filesystemEntries:2};
  const fetch = async (url, options) => {
    assert.equal(url, 'http://127.0.0.1:4242/work/project-setup');
    assert.equal(options.redirect, 'manual');
    assert.equal(options.headers.authorization, `Bearer ${token}`);
    assert.deepEqual(JSON.parse(options.body), {action:'new',path,kind:'goal',yolo:false,wants:'Own words\n'});
    return new Response(JSON.stringify(preview));
  };
  assert.deepEqual(await runWorkProjectSetup(home,parsed,{input:Readable.from(['Own words\n']),fetch}),preview);
});

test('empty goal directions and malformed receipts fail closed without retry or fallback', async t => {
  const {home} = await fixture(t);
  let requests = 0;
  const fetch = async () => { requests++; return new Response(JSON.stringify({ok:true,home,epoch:'fixture',action:'inspect',path:'/fixture',status:'read',unexpected:'not a look'})); };
  const goal = parseWorkProjectSetup(['project','new','/fixture','--kind','goal','--wants-file','-']);
  await assert.rejects(runWorkProjectSetup(home,goal,{input:Readable.from([' ']),fetch}), /goal needs/);
  assert.equal(requests,0);
  await assert.rejects(runWorkProjectSetup(home,parseWorkProjectSetup(['project','inspect','/fixture']),{fetch}), /unconfirmed/);
  assert.equal(requests,1);
});
