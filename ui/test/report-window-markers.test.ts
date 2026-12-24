import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { savedCodemode } from '../src/features/agent-activity/codemode.ts'
import { SavedEntryStep } from '../src/features/reports/SavedRun.tsx'
import { Reader } from '../src/features/reports/Reader.tsx'
const LONG_BODY = `Private full account. ${'Detailed verification paragraph explaining every check that ran during this job. '.repeat(40)}`
const props = {
  report:{id:'report-exact',title:'Same title',body:'Private full account.',outcome:'completed'},
  onReply:()=>{},
}

test('the real reader marks only rendered report parts, and leads with short only on long non-critical reports',()=>{
  const shortOnBrief = renderToStaticMarkup(createElement(Reader,{...props,report:{...props.report,short:'Private short account.'}}))
  assert.match(shortOnBrief,/data-report-drive-part="full"/)
  assert.doesNotMatch(shortOnBrief,/data-report-drive-part="short"|data-ui-drive-control="report-full"/)
  const short = renderToStaticMarkup(createElement(Reader,{...props,report:{...props.report,body:LONG_BODY,short:'Private short account.'}}))
  assert.match(short,/data-reader="report-exact"/)
  assert.match(short,/data-report-drive-page="true"/)
  assert.match(short,/data-report-drive-part="short"/)
  assert.match(short,/data-ui-drive-control="report-full" aria-expanded="false"/)
  assert.doesNotMatch(short,/data-report-drive-part="full"|Private full account\./)
  const full = renderToStaticMarkup(createElement(Reader,props))
  assert.match(full,/data-report-drive-part="full"/)
  assert.match(full,/Private full account\./)
  assert.doesNotMatch(full,/data-report-drive-part="short"|data-ui-drive-control="report-full"/)
})

 test('saved entry step and explicit native field/fold targets are rendered',()=>{
   const entry={id:'fixture',type:'message',message:{role:'assistant',content:[{type:'thinking',thinking:Array.from({length:500},()=> 'synthetic thought').join('\n')},{type:'toolCall',name:'synthetic',id:'tool-id',arguments:{sample:1}}]}}
   const step=renderToStaticMarkup(createElement(SavedEntryStep,{entry,codemode:new Map(),index:2}))
   assert.match(step,/data-saved-step="3"/)
   assert.match(step,/data-saved-fold="thinking"/)
   assert.match(step,/data-saved-fold="fields"/)
   assert.match(step,/data-saved-field="tool-parameters"/)
   assert.match(step,/data-saved-control="thinking-more"/)
 })

 test('actual saved Codemode card exposes only its closed fold and offered aggregate pagination',()=>{
   const source={id:'s',type:'message',message:{role:'assistant',content:[{type:'toolCall',name:'codemode',id:'c',arguments:{code:'synthetic source'}}]}}
   const result={id:'r',type:'message',message:{role:'toolResult',toolName:'codemode',toolCallId:'c',content:Array.from({length:500},()=> 'synthetic result').join('\n')}}
   const step=renderToStaticMarkup(createElement(SavedEntryStep,{entry:source,codemode:savedCodemode([source,result]),index:0}))
   assert.match(step,/data-saved-control="codemode" data-step-toggle="true" aria-expanded="false"/)
   assert.match(step,/data-saved-control="codemode-output-more"/)
   assert.doesNotMatch(step,/data-saved-control="codemode-(source|fields)-more"/)
 })
