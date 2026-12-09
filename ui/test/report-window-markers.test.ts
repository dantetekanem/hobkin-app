import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { Reader } from '../src/features/reports/Reader.tsx'
const props = {
  report:{id:'report-exact',title:'Same title',body:'Private full account.',outcome:'completed'},
  at:1,of:1,onStep:()=>{},onClose:()=>{},onReply:()=>{},
}

test('the real reader marks only rendered report parts, and short is native first view',()=>{
  const short = renderToStaticMarkup(createElement(Reader,{...props,report:{...props.report,short:'Private short account.'}}))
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
