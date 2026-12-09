import test from 'node:test';
import assert from 'node:assert/strict';
import {parseQuestionsArgs,matchesQuestionWindowReceipt} from '../src/cli/question-window-contract.mjs';

test('question flags stage exact ordered answers; missing revision and malformed input fail',()=>{
  const given=[{values:['b','a'],typed:'own'},{value:'c'}];
  const {action}=parseQuestionsArgs(['answer','same','--revision','rev','--answers-json','-'],JSON.stringify(given));
  assert.deepEqual(action.answers,given);
  const steps=[{question:'one',other:true,choices:[{value:'b',label:'B'},{value:'a',label:'A'}],multiple:true},{question:'two',other:true,choices:[{value:'c',label:'C'}]}];
  const receipt={op:'answer',id:'same',revision:'rev',from:'fixture',state:'review',at:2,steps,given};
  assert.equal(matchesQuestionWindowReceipt(action,receipt),true);
  assert.equal(matchesQuestionWindowReceipt(action,{...receipt,given:[...given].reverse()}),false);
  assert.equal(matchesQuestionWindowReceipt(action,{...receipt,revision:'new'}),false);
  assert.throws(()=>parseQuestionsArgs(['answer','same','--value','a']));
  assert.throws(()=>parseQuestionsArgs(['answer','same','--revision','rev','--typed','a','--value','a']));
  assert.throws(()=>parseQuestionsArgs(['answer','same','--revision','rev','--answers-json','-'],'{"value":"a"}'));
});
