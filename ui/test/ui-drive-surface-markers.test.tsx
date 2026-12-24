import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { PageTabStrip } from '../src/components/ui/page-tabs.tsx'
import { ReadChoice } from '../src/features/reports/Controls.tsx'
import { Reader } from '../src/features/reports/Reader.tsx'
import type { Report } from '../src/features/reports/report.ts'
import { ProjectView } from '../src/features/project/ProjectPage.tsx'

// Read the rendered opening tags only; titles, labels and other content are not an observation source.
const marked = (html: string, attribute: string) => (html.match(/<[a-z]+\b[^>]*>/g) ?? []).filter(tag => tag.includes(` ${attribute}=`))
const attr = (tag: string, name: string) => tag.match(new RegExp(` ${name}="([^\"]*)"`))?.[1]

test('Work page tab observations track the real ARIA-selected tab and exclude unrelated tabs', () => {
  const tabs = [{ value: 'work', label: 'Work' }, { value: 'numbers', label: 'Statistics' }]
  const render = (id: string, value: string) => renderToStaticMarkup(createElement(PageTabStrip, { id, value, tabs, label: 'Pages', still: true, onChoose() {} }))
  for (const { value } of tabs) {
    const observed = marked(render('work', value), 'data-ui-drive-tab')
    assert.deepEqual(observed.map(tag => [attr(tag, 'data-ui-drive-tab'), attr(tag, 'aria-selected')]), tabs.map(tab => [tab.value, String(tab.value === value)]))
    assert.deepEqual(marked(render('unreviewed-tab-strip', value), 'data-ui-drive-tab'), [])
  }
  assert.doesNotMatch(renderToStaticMarkup(createElement(PageTabStrip, { id: 'work', value: 'secret-title', tabs: [{ value: 'secret-title', label: 'Private' }], label: 'Pages', still: true, onChoose() {} })), /data-ui-drive-tab=/)
})

test('All and Unread have fixed keys and expose their real radio state, not counts or labels', () => {
  for (const unreadOnly of [false, true]) {
    const observed = marked(renderToStaticMarkup(createElement(ReadChoice, { unreadOnly, unread: 14, onChoose() {} })), 'data-ui-drive-control')
    assert.deepEqual(observed.map(tag => [attr(tag, 'data-ui-drive-control'), attr(tag, 'aria-checked')]), [['reports-show-all', String(!unreadOnly)], ['reports-show-unread', String(unreadOnly)]])
  }
})

test('the actual report reader exposes an initially collapsed full report control only on long reports with a short version', () => {
  const longBody = `Full report. ${'Detailed check results and verification evidence for this run. '.repeat(45)}`
  const report: Report = { id: 'report-1', title: 'Example', at: '2026-11-20', scheduleId: 'routine-1', body: longBody, outcome: 'completed' }
  const render = (over: Partial<Report> = {}) => renderToStaticMarkup(createElement(Reader, { report: { ...report, ...over }, onReply() {} }))
  assert.deepEqual(marked(render(), 'data-ui-drive-control'), [])
  assert.deepEqual(marked(render({ body: 'Brief report.', short: 'Short report' }), 'data-ui-drive-control'), [])
  assert.deepEqual(marked(render({ short: 'Short report' }), 'data-ui-drive-control').map(tag => [attr(tag, 'data-ui-drive-control'), attr(tag, 'aria-expanded')]), [['report-full', 'false']])
})

test('a project only publishes a typed identity when its project page is known and live', () => {
  const render = (known: boolean, live: boolean) => renderToStaticMarkup(createElement(ProjectView, { slug: 'project-1', live, page: known ? { kind: 'not-taken', name: 'Project', state: 'proposed', line: 'Example' } : { kind: 'unknown', name: 'Project', line: 'Unknown' } }))
  for (const known of [false, true]) for (const live of [false, true]) {
    const tags = marked(render(known, live), 'data-ui-drive-entity-id')
    assert.deepEqual(tags.map(tag => [attr(tag, 'data-ui-drive-entity-kind'), attr(tag, 'data-ui-drive-entity-id')]), known && live ? [['project', 'project-1']] : [])
  }
})
