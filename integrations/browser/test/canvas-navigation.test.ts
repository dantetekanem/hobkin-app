import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readCanvas } from 'hobkin/src/cli/canvas.mjs'
import { answered, callTool, readyPart, stateOf } from './support.ts'

for (const [agent, owner] of [
  ['hobkin:0a1b2c3d:4', '0a1b2c3d'],
  ['session:hobkin-preview-abcd', 'session-hobkin-preview-abcd'],
] as const) test(`${agent} opens and navigates its own visible canvas by default`, async t => {
  const { part, root } = await readyPart(t)
  const opened = await callTool(part, { do: 'open', url: 'https://example.org/' }, agent)
  assert.equal(opened.failed, false, opened.text)
  assert.equal(readCanvas(root, owner).state.url, 'https://example.org/')
  assert.equal(readCanvas(root, 'main').state.open, false)
  const pending = callTool(part, { target: 'canvas', do: 'read' }, agent)
  await new Promise(resolve => setImmediate(resolve))
  const [request] = stateOf(part).navigation!
  assert.equal(request!.owner, owner)
  assert.equal(await answered(part, 'browser.canvas.claim', { id: request!.id, owner: 'main' }), null)
  assert.deepEqual(await answered(part, 'browser.canvas.claim', { id: request!.id, owner }), { do: 'read' })
  assert.equal(await answered(part, 'browser.canvas.claim', { id: request!.id, owner }), null)
  await answered(part, 'browser.canvas.finish', { id: request!.id, owner, text: 'https://example.org/about' })
  assert.match((await pending).text, /example.org\/about/)
})

test('interactive steps batch into a single canvas claim, without exposing typed text in shared state', async t => {
  const { part } = await readyPart(t)
  await callTool(part, { do: 'open', url: 'https://example.org' })
  const steps = [
    { do: 'fill', on: 'Email', text: 'draft@example.org' }, { do: 'type', on: 'Message', text: 'hello' },
    { do: 'type', text: ' focused' }, { do: 'press', key: 'Command+a' },
    { do: 'press', key: 'Space', repeat: 5, delayMs: 15 },
    { do: 'click', on: 'Submit' }, { do: 'click', x: 120, y: 80, button: 'right' as const, modifiers: ['shift'] },
    { do: 'dblclick', on: 'Item' }, { do: 'rightclick', x: 50, y: 60 },
    { do: 'select', on: 'Plan', option: 'Basic' },
    { do: 'drag', on: 'Draft', to: 'Ready' }, { do: 'drag', x: 10, y: 10, toX: 200, toY: 120 },
    { do: 'hover', on: 'Help' }, { do: 'scroll', by: 210, x: 50, y: 50 },
    { do: 'screenshot', annotate: true }, { do: 'console' }, { do: 'signin', item: 'GitHub', submit: true },
    { do: 'upload', on: 'Choose folder' },
    { do: 'upload', on: 'Upload', files: ['/tmp/a.pdf'], directory: false },
    { do: 'drop', on: 'Dropzone', files: ['/tmp/b.png'] },
    { do: 'paste', on: 'Message', text: 'pasted' },
    { do: 'check', on: 'Agree' },
    { do: 'uncheck', on: 'Agree' },
    { do: 'select', on: 'Tags', options: ['Red', 'Blue'] },
    { do: 'drag', on: 'Slider', dx: 80, dy: 0, dragSteps: 12, mode: 'native' as const },
    { do: 'drag', on: 'Draft', to: 'Ready', position: 'bottom' as const, mode: 'html5' as const },
    { do: 'dialog', action: 'accept' as const, text: 'ok' },
    { do: 'downloads', wait: true, timeoutMs: 5000 },
    { do: 'screenshot', full: true },
    { do: 'screenshot', on: 'e1' },
    { do: 'pdf', path: '/tmp/out.pdf' },
    { do: 'zoom', action: 'in' as const },
    { do: 'find', text: 'hello', direction: 'next' as const, caseSensitive: true },
    { do: 'pages', action: 'focus' as const, id: 'p1' },
  ]
  const pending = callTool(part, { steps, json: true })
  await new Promise(resolve => setImmediate(resolve))
  const [request] = stateOf(part).navigation ?? []
  assert.ok(request, 'contiguous canvas steps dispatch as one request')
  assert.deepEqual(Object.keys(request).sort(), ['id', 'owner', 'revision', 'url'])
  assert.doesNotMatch(JSON.stringify(request), /draft@example\.org|hello|focused/)
  assert.equal(stateOf(part).controlling?.[0]?.owner, 'main')
  assert.match(stateOf(part).controlling?.[0]?.label ?? '', /Running \d+ steps/)
  const key = { id: request.id, owner: 'main' }
  const claimed = await answered(part, 'browser.canvas.claim', key)
  assert.deepEqual(claimed, steps)
  await answered(part, 'browser.canvas.finish', {
    ...key,
    text: JSON.stringify(steps.map(s => ({ do: s.do, ok: true, text: 'ok' }))),
  })
  const parsed = JSON.parse((await pending).text)
  assert.equal(parsed.ok, true)
  assert.equal(parsed.steps.length, steps.length)
  // Session stays active with live: false between steps until released or closed.
  assert.equal(stateOf(part).controlling?.[0]?.owner, 'main')
  assert.equal(stateOf(part).controlling?.[0]?.live, false)
  await answered(part, 'browser.canvas.release', { owner: 'main' })
  assert.equal(stateOf(part).controlling, undefined, 'control state clears once released')
})

test('browser_run rejects unsafe URLs and background jobs without a canvas', async t => {
  const { part } = await readyPart(t)

  const background = await callTool(part, { do: 'open', url: 'https://example.org' }, 'work-123')
  assert.equal(background.failed, true)
  assert.match(background.text, /own canvas/)

  for (const badUrl of [
    'http://127.0.0.1:5187/',
    'http://localhost:4848/',
    'file:///etc/passwd',
    'javascript:alert(1)',
    'https://user:pass@example.org/',
  ]) {
    const answer = await callTool(part, { do: 'open', url: badUrl })
    assert.equal(answer.failed, true, badUrl)
  }
})

test('canvas control clears on failed initial calls, ends when the turn finishes, and never leaks into the next turn', async t => {
  const record = { state: 'working', run: 'hobkin:0a1b2c3d:4' as string | null }
  const { part } = await readyPart(t, {}, {
    hobkin: () => ({ hobkins: { records: { '0a1b2c3d': record } } }),
  })
  const agent = 'hobkin:0a1b2c3d:4'

  // A failed first call (canvas not open yet) must never leave a ghost control banner behind.
  const failed = await callTool(part, { do: 'read' }, agent)
  assert.equal(failed.failed, true)
  assert.equal(stateOf(part).controlling, undefined)

  // Opening a canvas starts a control session that stays solidly active while this turn keeps working.
  const opened = await callTool(part, { do: 'open', url: 'https://example.org/' }, agent)
  assert.equal(opened.failed, false)
  assert.equal(stateOf(part).controlling?.[0]?.owner, '0a1b2c3d')
  assert.equal(stateOf(part).controlling?.[0]?.live, false)

  // As soon as the turn finishes, controlling prunes synchronously with zero stale glow.
  record.state = 'waiting'
  record.run = null
  assert.equal(stateOf(part).controlling, undefined)

  // A subsequent turn starting right away does not inherit the finished turn's session.
  record.state = 'working'
  record.run = 'hobkin:0a1b2c3d:5'
  assert.equal(stateOf(part).controlling, undefined)

  // And even if a new turn starts immediately before waiting is observed, a different run id prunes the old session.
  const openedTurn5 = await callTool(part, { do: 'open', url: 'https://example.org/' }, 'hobkin:0a1b2c3d:5')
  assert.equal(openedTurn5.failed, false)
  assert.equal(stateOf(part).controlling?.[0]?.owner, '0a1b2c3d')
  record.run = 'hobkin:0a1b2c3d:6'
  assert.equal(stateOf(part).controlling, undefined)
})

test('open accepts local file paths through context.openLocalFile while keeping url strictly http/https', async t => {
  const openedFiles: { owner: string; filePath: string }[] = []
  const { part } = await readyPart(t, {}, {
    openLocalFile: (owner, filePath) => {
      openedFiles.push({ owner, filePath })
      return { url: 'http://127.0.0.1:41234/canvas-file/deadbeef/report.pdf', title: 'report.pdf' }
    },
  })

  const ok = await callTool(part, { do: 'open', file: '/tmp/report.pdf' })
  assert.equal(ok.failed, false, ok.text)
  assert.match(ok.text, /report\.pdf/)
  assert.deepEqual(openedFiles, [{ owner: 'main', filePath: '/tmp/report.pdf' }])

  const relative = await callTool(part, { do: 'open', file: 'relative/report.pdf' })
  assert.equal(relative.failed, true)
  assert.match(relative.text, /absolute path/)

  const both = await callTool(part, { do: 'open', url: 'https://example.org', file: '/tmp/report.pdf' })
  assert.equal(both.failed, true)
  assert.match(both.text, /either `url` or `file`/)
})
