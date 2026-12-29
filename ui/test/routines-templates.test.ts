import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement } from 'react'
import { mountView, passing, readViews } from './view-draws.ts'
import { templateSuggestion, useRoutineSuggestion } from '../src/features/routines/ask.ts'
import type { RoutineTemplate } from '../src/features/routines/types.ts'

readViews({ 'components/ui/tooltip.tsx': { Tooltip: passing, TooltipTrigger: 'button', TooltipContent: () => null } })
const { Templates } = await import('../src/features/routines/Extras.tsx')

function template(id: string, ...goals: string[]): RoutineTemplate {
  return { id, goals, title: id, source: 'hobkin', summary: 'Summary', recurrence: 'Daily', version: 2, needs: [], effort: 'low', fits: '', asks: null }
}

test('the template library groups by purpose once, skips empty categories and drafts the exact keyboard selection', async () => {
  const dependency = template('dependency-watch', 'code')
  const templates = [
    dependency, template('weekly-review', 'project', 'code'), template('morning-brief', 'code', 'life'),
    { ...template('my-check'), source: 'yours' as const }, template('interviews', 'job'),
  ]
  const prior = useRoutineSuggestion.getState()
  let asked = 0
  const view = await mountView(() => createElement(Templates, { templates, walkable: true, onAsked: () => asked++ }), true)
  try {
    const groups = view.container.querySelectorAll('[role="group"]')
    const rows = groups.map(group => group.querySelectorAll('button[data-routine-definition="template"]'))
    assert.deepEqual(groups.map(group => group.getAttribute('aria-label')), ['Workday', 'Engineering', 'Personal', 'Career'])
    assert.deepEqual(rows.map(col => col.map(row => row.dataset.routineDefinitionId)), [
      ['morning-brief', 'weekly-review'], ['dependency-watch'], ['my-check'], ['interviews'],
    ])
    assert.equal(rows.flat().filter(row => row.hasAttribute('data-stop')).length, templates.length)
    await view.change(() => rows[0]![1]!.press('ArrowRight'))
    assert.equal(document.activeElement, rows[1]![0], 'a shorter column lands on its last row')
    await view.change(() => rows[1]![0]!.press('ArrowRight'))
    assert.equal(document.activeElement, rows[2]![0], 'the missing business column does not strand the keyboard')
    await view.change(() => rows[2]![0]!.press('ArrowLeft'))
    assert.equal(document.activeElement, rows[1]![0])
    assert.equal(asked, 0)
    await view.change(() => rows[1]![0]!.click())
    assert.equal(asked, 1)
    assert.equal(useRoutineSuggestion.getState().suggestion?.text, templateSuggestion(dependency))
  } finally {
    await view.unmount()
    useRoutineSuggestion.setState(prior, true)
  }
})
