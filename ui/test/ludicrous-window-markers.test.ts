import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readViews, stillMotion } from './view-draws.ts'
import { SAMPLE_LUDICROUS } from '../src/features/work/ludicrous-sample.ts'
import { sampleWork } from '../src/features/work/sample.ts'

readViews({ 'motion/react': { motion: stillMotion, AnimatePresence: ({ children }: { children?: unknown }) => children ?? null } })
const { LudicrousPage } = await import('../src/features/work/LudicrousScreen.tsx')

/** A rendered Page confirms the same reviewed marker names consumed by the mocked mounted-window fixture. */
test('preflight and exact current run markers are rendered by the real Ludicrous page', () => {
  const project = sampleWork().projects.find(project => project.state === 'chosen' && project.kind !== 'goal')!
  const run = {...SAMPLE_LUDICROUS.run!,slug:project.slug}
  const preflight = renderToStaticMarkup(createElement(LudicrousPage,{state:{...SAMPLE_LUDICROUS,run:null},projects:[project],live:false,start:{slug:project.slug}}))
  assert.ok(preflight.includes('data-ludicrous-drive-root=""'))
  assert.ok(preflight.includes('data-ludicrous-run=""'))
  assert.ok(preflight.includes(`data-ludicrous-draft-project="${project.slug}"`))
  assert.ok(preflight.includes('<select data-ludicrous-project=""'))
  const active = renderToStaticMarkup(createElement(LudicrousPage,{state:{...SAMPLE_LUDICROUS,run},projects:[project],live:false}))
  assert.ok(active.includes(`data-ludicrous-run="${run.id}"`))
  assert.ok(active.includes(`data-ludicrous-run-project="${project.slug}"`))
  assert.ok(active.includes('data-ludicrous-phase="building"'))
  assert.ok(active.includes('data-ludicrous-run-summary=""'))
  assert.ok(!active.includes('data-ludicrous-result='))
  assert.ok(!active.includes('data-ludicrous-project='))
  const url = 'https://example.invalid/fixture/pull/3'
  const done = renderToStaticMarkup(createElement(LudicrousPage,{state:{...SAMPLE_LUDICROUS,run:{...run,phase:'done',pr:{url,draft:false}}},projects:[project],live:false}))
  assert.ok(done.includes('data-ludicrous-phase="done"'))
  assert.ok(done.includes('<select data-ludicrous-project=""'),'a finished run may display the next local draft box')
  assert.ok(done.includes(`<a data-ludicrous-result="false" href="${url}"`),'the finished run retains its own result link, outside the draft box')
  assert.equal(done.match(/data-ludicrous-result=/g)?.length,1)
})
