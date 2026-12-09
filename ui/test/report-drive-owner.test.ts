import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createUiDrive, type UiDriveObservation } from '../src/app/ui-drive.ts'

const id = 'session:fixture'
const action = {kind:'open-report', id, part:'full'} as const
const report = {id, part:'full'} as const
const before: UiDriveObservation = {screen:'reports', routeKey:'reports', owner:{}, visible:true, selection:`reports:${id}`, overlay:null, focus:null, controls:[]}

function fixture() {
  let next = before, changed = () => {}, ready = true, takeover = 0, applied = 0, mayAct = () => false
  let resolve!: () => void
  const promise = new Promise<void>(done => { resolve = done })
  const drive = createUiDrive({ observe: () => next, currentScreen: () => 'reports', navigate() {}, subscribeView: () => () => {},
    watchObservation: notify => { changed = notify; return () => {} }, wait: () => promise, takeover: () => takeover,
    openReport: (_action, _before, allowed) => {
      mayAct = allowed
      return Object.assign(() => {
        if (!ready || !allowed()) return false
        applied++
        return true
      }, {receipt:report})
    },
  })
  ready = false
  return { drive, mayAct: () => mayAct(), complete: () => { ready = true; resolve() }, applied: () => applied,
    update: (patch: Partial<UiDriveObservation>) => { next = {...before,...patch}; changed() }, takeOver: () => { takeover++ },
  }
}

test('only a matching landed report receives its ID and part; later reads have neither', async () => {
  const f = fixture(), pending = f.drive.run(action)
  assert.equal((await f.drive.run(action)).ok, false)
  f.complete()
  const result = await pending
  assert.deepEqual(result, {ok:true,view:{screen:'reports',revision:0,visible:true,focus:null,overlay:null,selection:null,overlayStack:[],report}})
  assert.equal(f.mayAct(), false)
  for (const action of [{kind:'read'}, {kind:'state'}] as const) {
    const read = await f.drive.run(action)
    assert.ok(read.ok && !Object.hasOwn(read.view, 'report') && read.view.selection !== id)
  }
  f.drive.dispose()
})

test('a suspended landing cannot re-entitle itself after owner loss, a cover, or user/socket takeover', async () => {
  for (const event of ['owner', 'hidden', 'overlay', 'surface', 'intent', 'abort', 'deadline', 'dispose']) {
    let wireReady = true
    const f = fixture(), controller = new AbortController(), pending = f.drive.run(action, controller.signal, () => wireReady)
    if (event === 'owner') f.update({owner:{}})
    if (event === 'hidden') f.update({visible:false})
    if (event === 'overlay') f.update({overlay:'spotlight', overlayStack:['spotlight']})
    if (event === 'surface') f.update({surface:'menu'})
    if (event === 'intent') f.takeOver()
    if (event === 'abort') controller.abort()
    if (event === 'deadline') wireReady = false
    if (event === 'dispose') f.drive.dispose()
    f.update({}) // Even a transient change before the next frame must be permanent for this request.
    assert.equal(f.mayAct(), false, event)
    f.complete()
    assert.equal((await pending).ok, false, event)
    assert.equal(f.applied(), 0, event)
    f.drive.dispose()
  }
})
