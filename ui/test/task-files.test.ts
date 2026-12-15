import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { scrollsInside } from '../src/features/agent-activity/boxes.ts'
import { mountView, readViews } from './view-draws.ts'

readViews({})
const { StepItem } = await import('../src/features/agent-activity/StepView.tsx')
const { taskFilesOf, taskFilesForTurn, TaskFiles, ReplyActions, renderTaskFilesReply } = await import('../src/features/hobkins/TaskFiles.tsx')
const files = Array.from({ length: 11 }, (_, n) => `src/file-${n}.ts`)
const reply = (action: string) => 'Updated the importer.\n\n```hobkin-files\n' + JSON.stringify({ project: 'shop', branch: 'import', action, files: [...files, files[0]] }) + '\n```'

test('a completed task shows its eleven distinct files and only its project action', () => {
  for (const [route, button] of [['pr', 'Open a Pull Request'], ['push', 'Commit and push'], ['update-pr', 'Update Pull Request'], ['local', null]] as const) {
    const summary = taskFilesOf(reply(route))!
    assert.equal(summary.text, 'Updated the importer.')
    const html = renderToStaticMarkup(createElement(TaskFiles, { summary })) + choices(summary.text, summary.action)
    assert.match(html, /11 files changed/)
    for (const path of files) assert.ok(html.includes(path))
    assert.equal((html.match(/Open a Pull Request|Commit and push|Update Pull Request/g) ?? []).length, button ? 1 : 0)
    if (button) assert.ok(html.includes(button))
  }
})

test('scrolling within an expanded file list does not take the chat off the newest message', async t => {
  const paths = Array.from({ length: 32 }, (_, i) => `src/file-${i}.ts`)
  const stats = Object.fromEntries(paths.map(path => [path, { status: 'modified', added: 3, removed: 1 }]))
  const summary = taskFilesOf('```hobkin-files\n' + JSON.stringify({ project: 'shop', branch: 'main', action: 'local', files: paths, stats }) + '\n```')!
  const view = await mountView(() => createElement(TaskFiles, { summary }))
  t.after(() => view.unmount())
  const toggle = view.container.querySelector('button')!
  await view.change(() => toggle.click())
  const list = view.container.querySelector('ul')!
  assert.equal(list.closest('[hidden]'), null)
  const rows = list.querySelectorAll('li')
  Object.assign(list, { clientHeight: 288, scrollHeight: rows.length * 32, scrollTop: 60 })
  const counts = rows[2]!.querySelector('span[title]')!
  assert.equal(scrollsInside(counts, -40), true)
  assert.equal(scrollsInside(counts, 40), true)
  assert.equal(scrollsInside(toggle, -40), false)
  list.scrollTop = 0
  assert.equal(scrollsInside(rows[0]!, -40), false, 'at the top the transcript can scroll again')
})

function choices(reply: string, action?: 'pr' | 'push' | 'local' | 'update-pr') {
  return renderToStaticMarkup(createElement(ReplyActions, { reply, action, request: async () => {} }))
}

test('a closing confirmation takes precedence over the file action, with or without a manifest', () => {
  for (const html of [choices('The fixes haven’t been pushed. **Commit and push them to PR #26?**', 'pr'), choices('Should I apply the fix?')]) {
    assert.match(html, /Yes, go ahead/)
    assert.match(html, /No, let’s rethink/)
    assert.doesNotMatch(html, /Open a Pull Request/)
  }
  for (const text of ['Which branch should I use?', 'Should I push or wait?', 'Should I push? Not yet.', '```\nShould I push?\n```']) assert.equal(choices(text), '')
})

test('a durable activity reply shows the file summary before or after the turn ends, without a shipping action', () => {
  const step = { kind: 'says', key: 'reply', entries: [], text: reply('push') } as const
  for (const ended of [false, true]) {
    const html = renderToStaticMarkup(createElement(StepItem, { step, ended, timeOf: () => undefined, renderSays: renderTaskFilesReply }))
    assert.match(html, /Updated the importer/)
    assert.match(html, /11 files changed/)
    assert.doesNotMatch(html, /Commit and push|hobkin-files|<pre/)
  }
})

function card(stats: Record<string, unknown>) {
  const manifest = { project: 'shop', branch: 'import', action: 'local', files: [...Object.keys(stats), Object.keys(stats)[0]], stats }
  const summary = taskFilesOf('```hobkin-files\n' + JSON.stringify(manifest) + '\n```')!
  return renderToStaticMarkup(createElement(TaskFiles, { summary }))
}

test('the collapsed card totals the task diff; expanded rows distinguish added, modified, deleted and renamed files', () => {
  const html = card({
    'new.ts': { status: 'added', added: 9, removed: 0 },
    'app.ts': { status: 'modified', added: 2, removed: 3 },
    'old.ts': { status: 'deleted', added: 0, removed: 8 },
    'now.ts': { status: 'renamed', from: 'then.ts', added: 0, removed: 0 },
  })
  assert.match(html.split('</button>')[0]!, /aria-expanded="false".*4 files changed.*11 lines added, 11 lines removed/)
  for (const [status, path, counts] of [['Added', 'new.ts', '9 lines added, 0 lines removed'], ['Modified', 'app.ts', '2 lines added, 3 lines removed'], ['Deleted', 'old.ts', '0 lines added, 8 lines removed'], ['Renamed', 'then.ts', '0 lines added, 0 lines removed']]) {
    const row = html.split('<li ').map(part => part.split('</li>')[0]!).find(part => part.includes(path!))
    assert.ok(row?.includes(status!) && row.includes(counts!))
  }
})

test('a finished group shows its edit counts once, not on the following commit receipt', () => {
  const path = files[0]!
  const text = reply('local')
  const edit = { n: 1, run: 'one', asked: 'Fix the alignment', reply: text }
  const commit = { n: 2, run: 'two', asked: 'commit', reply: text }
  const activity = { entries: [{ id: 'edit', kind: 'tool', name: 'edit', state: 'completed', input: JSON.stringify({ path: `/work/shop/${path}`, edits: [{ oldText: 'before', newText: 'after' }] }) }], seenAt: () => undefined } as const
  const summary = taskFilesForTurn(edit, { one: activity })!
  assert.deepEqual(summary.files[0]?.lines, { added: 1, removed: 1 })
  for (const asked of ['commit', 'Commit and push for only the task edits in the Files changed summary of turn 1. Verify the project.']) {
    const receipt = taskFilesForTurn({ ...commit, asked }, {})!
    assert.equal(receipt.text, 'Updated the importer.')
    assert.equal(receipt.files.length, 0)
  }
})

test('binary files and unmeasured counts do not become zero-line changes', () => {
  const html = card({ 'logo.png': { status: 'added', binary: true }, 'mixed.ts': { status: 'modified', added: -1, removed: 8 } })
  assert.match(html, /Binary/)
  assert.match(html, /Line counts unavailable/)
  assert.doesNotMatch(html, /0 lines added/)
})

test('local manifests render mixed project and outside-project paths as one durable file card', () => {
  const paths = ['SKILLS.md', 'skills/ruby-post-processing/SKILL.md', '../../.pi/agent/AGENTS.md', '../../.pi/agent/skills/ruby-post-processing']
  const stats = Object.fromEntries(paths.map((path, i) => [path, { added: i + 1, removed: i }]))
  const text = 'Updated the project and agent guidance.\n\n```hobkin-files\n' + JSON.stringify({ project: 'leo-personal-pi', branch: 'main', action: 'local', files: paths, stats }) + '\n```'
  const summary = taskFilesOf(text)!
  assert.ok(summary)
  assert.deepEqual(summary.files.map(file => file.path), paths)
  const html = renderToStaticMarkup(createElement(TaskFiles, { summary }))
  assert.match(html, /4 files changed/)
  for (const path of paths) assert.ok(html.includes(path))
  assert.match(html, /10 lines added, 6 lines removed/)
  assert.doesNotMatch(html, /Commit and push|Open a Pull Request|hobkin-files|<pre/)
})

test('ordinary replies and malformed handoffs stay plain replies', () => {
  for (const text of ['No files changed.', reply('pr') + '\nMore text', reply('deploy'), reply('push').replace('src/file-0.ts', '../private'), reply('local').replace('src/file-0.ts', 'C:/private')]) assert.equal(taskFilesOf(text), null)
})
