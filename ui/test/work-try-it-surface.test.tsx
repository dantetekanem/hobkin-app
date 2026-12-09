import assert from 'node:assert/strict'
import { test } from 'node:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { Dialog } from '@base-ui/react/dialog'
import { sampleWork } from '../src/features/work/sample.ts'
import { TryIt } from '../src/features/work/TryItSheet.tsx'

test('the actual Try it surface renders version marker, directions, run and sources without a request', () => {
  const work = sampleWork()
  const change = work.finished.flatMap(group=>group.changes).find(card=>card.branch && !card.pr)!
  const html = renderToStaticMarkup(<Dialog.Root open><TryIt change={change} live={false} /></Dialog.Root>)
  assert.match(html,/data-work-try-version=/)
  assert.match(html,/data-work-try-guide="read"/)
  assert.ok(html.includes(`data-work-try-guide-slug="${change.slug}"`))
  assert.match(html,/data-work-try-directions=/)
  assert.match(html,/git fetch/)
  assert.match(html,/data-work-try-run-lines=/)
  assert.match(html,/Last run|Not run yet/)
  assert.match(html,/From |No run guide yet|Its sources were not recorded/)
})
