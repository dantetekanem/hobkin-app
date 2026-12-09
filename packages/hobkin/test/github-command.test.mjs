import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isGitHubOpen, parseGitHubCommand, readGitHubCollection, runGitHubCommand } from '../src/cli/github-command.mjs';

const head = 'a'.repeat(40);
const github = (...args) => parseGitHubCommand('integrations', ['github', ...args]);

test('GitHub commands identify contribution, exact kind and filters', () => {
  assert.deepEqual(github('list', '--tab', 'issues', '--project', 'billing-api', '--order', 'oldest', '--json'), {
    kind: 'list', action: 'list', contribution: 'github.issues.v1', query: { tab: 'issues', project: 'billing-api', order: 'oldest' }, json: true,
  });
  const args = ['integration', 'github', '--tab', 'pulls'];
  assert.equal(isGitHubOpen(args), true);
  assert.equal(isGitHubOpen(['integration', 'other', '--tab', 'pulls']), false);
  assert.equal(isGitHubOpen(['integration', 'github', '--screen', 'github']), false);
  assert.equal(parseGitHubCommand('open', args).action, 'open');
});

test('filtered open uses only the native window handoff and fails closed on refusal', async () => {
  const calls = [];
  const dependencies = { runUiDrive: async (home, request) => { calls.push({home, request}); return 'window receipt'; },
    resolveContext: () => { throw Error('unexpected cached read'); } };
  assert.equal(await runGitHubCommand('/unused', 'open', ['integration','github','--tab','issues','--project','billing-api','--order','oldest','--json'], dependencies), 'window receipt');
  assert.deepEqual(calls[0], { home:'/unused', request:{ action:{ kind:'open-collection', integration:'github', screen:'github', collection:'github.issues.v1', project:'billing-api', order:'oldest' }, json:true } });
  await runGitHubCommand('/unused','open',['integration','github','--tab','pulls'],dependencies);
  assert.deepEqual(calls[1].request.action, { kind:'open-collection', integration:'github',screen:'github',collection:'github.pulls.v1',project:null,order:'newest' });
  await assert.rejects(() => runGitHubCommand('/unused','open',['integration','github','--project','billing-api'],dependencies), /Invalid GitHub command/);
  await assert.rejects(() => runGitHubCommand('/unused','open',['integration','github','--tab','issues'],{ ...dependencies, runUiDrive: async () => { throw Error('unavailable'); } }), /unavailable/);
  assert.equal(calls.length,2);
});

test('exact repo number head, review open/start/retry distinct, close reason explicit', () => {
  const args = ['alpha/api', '7', '--head', head];
  for (const action of ['show', 'open', 'review', 'start', 'retry']) {
    assert.deepEqual(github('pull', action, ...args), {kind:'pull', action, contribution:'github.pulls.v1', query:{repo:'alpha/api',number:7,head},json:false});
  }
  assert.equal(github('issue', 'close', 'beta/api', '7').query.reason, 'completed');
  assert.equal(github('issue', 'close', 'beta/api', '7', '--reason', 'not-planned').query.reason, 'not-planned');
  assert.throws(() => github('pull', 'show', 'alpha/api', '7'));
  assert.throws(() => github('pull', 'show', 'alpha/api', '7', '--head', 'a'));
  assert.throws(() => github('issue', 'close', '7'));
  assert.throws(() => github('issue', 'close', 'alpha/api', '7', '--reason', 'completed', '--reason', 'not-planned'));
  assert.throws(() => github('issue', 'queue', '../api', '7'));
  assert.throws(() => github('issue', 'queue', 'alpha/api', '7', '--force'));
  assert.throws(() => github('list', '--tab', 'pulls', '--tab', 'issues'));
  assert.throws(() => github('pull', 'show', 'alpha/api', '0007', '--head', head));
});

test('read client authenticates canonical home, projects only matching receipt, refuses mutation or wrong identity', async () => {
  const request = github('pull', 'show', 'Alpha/api', '7', '--head', head);
  const identity = { home: '/fixture/home', dataRoot: '/fixture/data', token: 'test-token-only', port: 34345 };
  const base = {
    id: request.contribution, connection:'connected', sample:true, refreshing:false, error:null, refreshedAt:'2025-01-01T00:00:00.000Z',
    more:{reviews:false,pulls:false,issues:false}, reviewError:null, projects:[], project:null, order:'newest',
  };
  const pull = { repo:'alpha/api', number:7, head, title:'Example', url:'https://github.com/alpha/api/pull/7', reviewId:'pr:alpha/api/7', ai:'none', aiOnly:false, reviewHead:null, size:null, updatedAt:'2025-01-01T00:00:00.000Z', review:'none', checks:'none', draft:false };
  const valid = { ok:true, home:identity.home, integration:'github', collection:request.contribution, data:{ ...base, pull } };
  let calls = 0;
  const dependencies = body => ({ resolveContext: async () => identity, fetchRequest: async (url, options) => {
    calls++;
    assert.equal(url, `http://127.0.0.1:${identity.port}/integrations/collections/read`);
    assert.equal(options.redirect, 'manual');
    assert.equal(options.headers['X-Hobkin-Home'], encodeURIComponent(identity.home));
    assert.equal(options.headers['X-Hobkin-Data-Root'], encodeURIComponent(identity.dataRoot));
    assert.equal(options.headers.authorization, `Bearer ${identity.token}`);
    assert.deepEqual(JSON.parse(options.body), { v:1, integration:'github', collection:request.contribution, query:{op:'show',repo:'Alpha/api',number:7,head} });
    return new Response(JSON.stringify(body), { status:200 });
  } });
  assert.deepEqual(await readGitHubCollection('/unused', request, dependencies(valid)), valid);
  for (const wrong of [
    {...valid,home:'/wrong'},
    {...valid,data:{...valid.data,pull:{...pull,repo:'beta/api'}}},
    {...valid,data:{...valid.data,pull:{...pull,head:'f'.repeat(40)}}},
    {...valid,data:{...valid.data,pull:{...pull,private:'forbidden'}}},
    {...valid,data:{...valid.data,pull:{...pull,title:identity.token}}},
  ]) await assert.rejects(() => readGitHubCollection('/unused', request, dependencies(wrong)), /Invalid GitHub collection receipt/);
  const count = calls;
  await assert.rejects(() => runGitHubCommand('/unused', 'integrations', ['github','issue','close','alpha/api','7'], dependencies(valid)), /operation is unavailable/);
  await assert.rejects(() => readGitHubCollection('/unused', github('refresh'), dependencies(valid)), /do not perform/);
  assert.equal(calls, count);
});
