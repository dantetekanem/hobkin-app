import assert from 'node:assert/strict';
import {test} from 'node:test';
import {parseSetupSuggestionsArgs, matchesSetupSuggestionsView} from '../src/cli/setup-suggestions-contract.mjs';

test('setup suggestions has narrowly typed operations and no scripted consent', () => {
  assert.deepEqual(parseSetupSuggestionsArgs(['--step','routines','--card','same-other@2','--edit','--cadence','weekly','--exclusions','','--json']), {action:{kind:'setup-suggestions-window',step:'routines',op:'edit',card:'same-other@2',cadence:'weekly',exclusions:''},json:true});
  assert.equal(parseSetupSuggestionsArgs(['--step','goals']), undefined);
  for (const args of [['--step','usage','--yes'],['--step','first-run','--run'],['--step','tour','--next'],['--step','routines','--card','Weekly Report','--keep'],['--step','routines','--card','same@1','--edit'],['--step','routines','--card','same@1','--edit','--cadence','x'.repeat(601)]]) assert.throws(()=>parseSetupSuggestionsArgs(args));
});

test('receipt cannot equate a draft with saved routines or human consent',()=>{
  const {action}=parseSetupSuggestionsArgs(['--step','routines','--card','same@1','--keep']);
  const view={screen:'setup',revision:2,visible:true,focus:null,overlay:'setup',selection:null,overlayStack:['setup'],setupSuggestions:{step:'routines',op:'keep',status:'draft',goal:'code',cards:[{key:'same@1',title:'Same',mark:'kept',cadence:'daily',exclusions:''}],card:'same@1'}};
  assert.equal(matchesSetupSuggestionsView(action,view),true);
  assert.equal(matchesSetupSuggestionsView(action,{...view,setupSuggestions:{...view.setupSuggestions,status:'saved'}}),false);
  assert.equal(matchesSetupSuggestionsView(action,{...view,setupSuggestions:{...view.setupSuggestions,cards:[{...view.setupSuggestions.cards[0],key:'same@2'}]}}),false);
});
