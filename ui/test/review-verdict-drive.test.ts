import { expect,test } from 'bun:test'
import { isVerdictFocusAction,matchesVerdictFocus } from 'hobkin/src/cli/review-verdict-focus-contract.mjs'
import { verdictFocusSelectors } from '../src/features/review/review-verdict-drive.ts'
const action={kind:'review-detail',op:'verdict-focus',id:'change:fixture:one',head:'a'.repeat(40),repo:'fixture',layer:'one',verdict:'approve-merge'} as const

test('focus receipt is tied to the exact native requested verdict and review',()=>{
  expect(isVerdictFocusAction(action)).toBe(true)
  expect(isVerdictFocusAction({...action,confirm:true})).toBe(false)
  expect(isVerdictFocusAction({...action,layer:'other'})).toBe(false)
  const view={screen:'review',visible:true,reviewDetail:{action,state:{status:'human-handoff',control:'Approve and merge'}}}
  expect(matchesVerdictFocus(action,view)).toBe(true)
  const ownAction={...action,id:'pr:fixture/repo/7',repo:'fixture/repo',layer:'#7'}
  expect(matchesVerdictFocus(ownAction,{...view,reviewDetail:{action:ownAction,state:{status:'human-handoff',control:'Merge'}}})).toBe(true)
  expect(matchesVerdictFocus(action,null)).toBe(false)
  expect(matchesVerdictFocus(action,{...view,reviewDetail:{...view.reviewDetail,action:{...action,head:'b'.repeat(40)}}})).toBe(false)
  expect(matchesVerdictFocus(action,{...view,reviewDetail:{...view.reviewDetail,state:{status:'merged',control:'Approve and merge'}}})).toBe(false)
  expect(matchesVerdictFocus(action,{...view,reviewDetail:{...view.reviewDetail,state:{status:'human-handoff',control:'Remove'}}})).toBe(false)
})
test('handoff focuses only controls corresponding to the exact verdict',()=>{
  expect(verdictFocusSelectors('approve-merge')).toEqual(['[data-submit-line][data-verdict="approve-merge"]'])
  expect(verdictFocusSelectors('discard-branch')).toEqual(['[data-remove-choice="delete"]','[data-submit-line][data-remove-kind="both"]'])
  expect(verdictFocusSelectors('discuss')).toEqual(['[data-rv-submit] [data-discuss]'])
})
