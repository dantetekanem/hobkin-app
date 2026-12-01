import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { hobkinAgentId, type HobkinSummary } from '#shared/protocol/hobkins.ts'
import type { StopExecutionArgs } from '#shared/commands/registry.ts'
import { HostConnection } from '../src/lib/host/connection.ts'
import { hostStore } from '../src/lib/host/client.ts'

registerHooks({ resolve: (specifier, context, next) => next(specifier.startsWith('@/') ? new URL(`../src/${specifier.slice(2)}`, import.meta.url).href : specifier, context) })
const { pressEndOf } = await import('../src/features/work/end-agent.ts')
const { useView } = await import('../src/app/view-store.ts')
Object.assign(globalThis, { CSS: { escape: String }, requestAnimationFrame: () => 0, document: { querySelector: () => null, addEventListener() {}, removeEventListener() {} } })

test('confirming End leaves a temporary agent once the host confirms the force stop', async t => {
  const runId = 'once:recap'
  const target = { kind: 'run' as const, runId, rootId: runId, parentId: null, label: 'Recap', canForce: true, canStop: true }
  hostStore.setState({ link: 'open', home: '/h', owner: { state: 'live', limits: { images: 4, imageBytes: 1 } },
    snapshot: { stopControls: { home: '/h', epoch: 'live', targets: [target] } } })
  const stop = t.mock.method(HostConnection.prototype, 'command', async (name: string, args: StopExecutionArgs) => {
    assert.equal(name, 'execution.stop')
    return { ...args, stop: { status: 'confirmed' }, closure: { status: 'confirmed' },
      descendants: { status: 'confirmed', cleanupScope: 'none', detachedCleanup: 'unknown' } }
  })
  useView.getState().openAgentCanvas(runId)
  pressEndOf(runId)
  assert.equal(stop.mock.callCount(), 0)
  pressEndOf(runId)
  await setImmediate()
  assert.equal(stop.mock.callCount(), 1)
  assert.notEqual(useView.getState().screen, 'agent')
})

const summary = (id: string): HobkinSummary => ({ id, title: id, cwd: '/project', engine: { kind: 'tier', tier: 'mid' }, state: 'waiting', turns: 0, run: null, last: null, waiting: null, createdAt: '' })

test('confirmed End opens the next chat in dock order, wraps at the end, and leaves the agent screen only when empty', async (t) => {
  const [first, middle, last] = ['00000001', '00000002', '00000003'] as const
  hostStore.setState({ snapshot: { hobkins: [first, middle, last].map(summary) } })
  const end = t.mock.method(HostConnection.prototype, 'command', async (name: string, { id }: { id: string }) => {
    assert.equal(name, 'hobkin.end')
    hostStore.setState(({ snapshot }) => ({ snapshot: { hobkins: snapshot.hobkins!.filter(h => h.id !== id) } }))
  })
  const view = useView.getState
  view().openAgentCanvas(hobkinAgentId(middle))
  for (const [closed, next] of [[middle, last], [last, first], [first, null]] as const) {
    const id = hobkinAgentId(closed)
    const before = end.mock.callCount()
    assert.equal(pressEndOf(id), true)
    assert.equal(end.mock.callCount(), before)
    assert.equal(view().openAgent, id)
    assert.equal(pressEndOf(id), true)
    await setImmediate()
    assert.equal(end.mock.callCount(), before + 1)
    assert.deepEqual([view().screen, view().openAgent], next ? ['agent', hobkinAgentId(next)] : ['home', null])
  }
})
