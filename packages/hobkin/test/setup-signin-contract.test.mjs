import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseSetupSigninArgs, providerObservation, matchesSetupSigninView } from '../src/cli/setup-signin-contract.mjs';
import { isPreOwnerSetupAction } from '../../../shared/protocol/setup-admission.ts';
import { parseProviderArgs } from '../src/cli/provider-defaults.mjs';

test('provider commands preserve B33 routing and reject auth operations or arbitrary arguments', () => {
  for (const words of [['show','claude-code'],['open','antigravity'],['configure','claude-code','--if-version','a'.repeat(64),'--enabled','true']]) {
    assert.equal(parseSetupSigninArgs(words),undefined);
    assert.equal(parseProviderArgs(words).request.op,words[0]);
  }
  assert.deepEqual(parseSetupSigninArgs(['connect','fixture','api-key','--json']), { action:{kind:'setup-signin-window',op:'connect',provider:'fixture',route:'api-key'}, json:true });
  for (const args of [['connect','fixture'],['connect','fixture','api-key','input'],['status','fixture','--token'],['list','--json','--json']]) assert.throws(() => parseSetupSigninArgs(args));
});
test('provider observation emits only known booleans and native routes, not profile or credential fields', () => {
  const models = {providers:[{id:'fixture',name:'private-profile',connected:true,signIn:{label:'private-label'},apiKey:{env:['private-env']},cloud:{},token:'private-token'}],models:[{provider:'fixture'}]};
  assert.deepEqual(providerObservation(models), [{id:'fixture',connected:true,routes:['sign-in','api-key','cloud'],modelAvailable:true}]);
  assert.equal(providerObservation(null), null);
});
test('receipts bind named provider and route and never assert auth',()=>{
  const {action}=parseSetupSigninArgs(['connect','fixture','cloud']);
  const view={screen:'connect',revision:1,visible:true,focus:null,overlay:null,selection:null,overlayStack:[],setupSignin:{op:'connect',provider:'fixture',route:'cloud',outcome:'awaiting-human'}};
  assert.equal(matchesSetupSigninView(action,view),true);
  assert.equal(matchesSetupSigninView(action,{...view,setupSignin:{...view.setupSignin,route:'sign-in'}}),false);
  assert.equal(matchesSetupSigninView(action,{...view,setupSignin:{...view.setupSignin,authUrl:'private'}}),false);
});

test('native control offers admit only closed names and exact opaque receipts, not pre-owner actions',()=>{
  const offer='a'.repeat(32),list=parseSetupSigninArgs(['controls']).action;
  const {action}=parseSetupSigninArgs(['focus','cancel',offer]);
  assert.equal(isPreOwnerSetupAction(list),false);assert.equal(isPreOwnerSetupAction(action),false);
  assert.throws(()=>parseSetupSigninArgs(['focus','arbitrary',offer]));
  assert.throws(()=>parseSetupSigninArgs(['focus','cancel','private-url']));
  const view={screen:'connect',revision:1,visible:true,focus:null,overlay:null,selection:null,overlayStack:[],setupSignin:{op:'focus',control:'cancel',offer,outcome:'awaiting-human'}};
  assert.equal(matchesSetupSigninView(action,view),true);
  assert.equal(matchesSetupSigninView(action,{...view,setupSignin:{...view.setupSignin,offer:'b'.repeat(32)}}),false);
  assert.equal(matchesSetupSigninView(list,{...view,setupSignin:{op:'controls',offer,controls:['cancel','private-label']}}),false);
});
