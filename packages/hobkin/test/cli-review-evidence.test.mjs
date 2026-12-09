import { test, expect } from 'bun:test';
import { parseEvidenceArgs, matchesEvidence } from '../src/cli/review-evidence-contract.mjs';
const id = 'change:fox:work';
const base = ['--repo','fox','--head','a'.repeat(40),'--layer','work'];
const run = '20260101-121212-model-abcd';
test('reads exact saved evidence and rejects unrelated commands', () => {
  expect(parseEvidenceArgs('reviews',['show',id])).toBeUndefined();
  const {action} = parseEvidenceArgs('reviews',['show',id,'--part','tests',...base]);
  expect(action).toMatchObject({id,repo:'fox',head:'a'.repeat(40),layer:'work',op:'evidence-read',part:'tests'});
  expect(() => parseEvidenceArgs('reviews',['show',id,'--part','tests',...base,'--head','b'.repeat(40)])).toThrow();
  const view={screen:'review',selection:id,visible:true,revision:1,reviewDetail:{action,state:{part:'tests',data:[{id:'t1',title:'saved test',status:'not-run',covers:['u1'],supports:null,anchors:[],ranIn:null}]}}};
  expect(matchesEvidence(action,view)).toBe(true);
  expect(matchesEvidence(action,{...view,reviewDetail:{action:{...action,head:'b'.repeat(40)},state:view.reviewDetail.state}})).toBe(false);
  expect(matchesEvidence(action,{...view,reviewDetail:{action,state:{part:'tests',data:[{title:'invented'}]}}})).toBe(false);
});
test('parses an exact linked proof without allowing ambiguous selectors', () => {
  expect(parseEvidenceArgs('open',['review',id,'--proof',run,'--part','graph','--failure','1',...base]).action).toMatchObject({op:'proof-open',run,part:'graph',failure:1});
  expect(() => parseEvidenceArgs('open',['review',id,'--proof',run,'--part','run','--failure','1',...base])).toThrow();
  expect(() => parseEvidenceArgs('open',['review',id,'--proof','wrong',...base])).toThrow();
});
test('repeat accepts only an exact human handoff, never recorded/checking admission', () => {
  const {action}=parseEvidenceArgs('reviews',['proof','repeat',id,run,...base]);
  const state={run,part:'run',failure:null,status:'human-handoff',command:`hobkin proof again ${run}`};
  const view={screen:'review',selection:id,visible:true,revision:1,reviewDetail:{action,state}};
  expect(matchesEvidence(action,view)).toBe(true);
  for(const changed of [{status:'checking'},{status:'recorded'},{command:'hobkin proof again another'},{run:'20260101-121212-other-abcd'}])
    expect(matchesEvidence(action,{...view,reviewDetail:{action,state:{...state,...changed}}})).toBe(false);
});
