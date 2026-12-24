import assert from 'node:assert/strict'
import { test } from 'node:test'
import { activityRows, interleaveActivity, sourceKeys } from '../src/integration/agent-activity.ts'

const id = 'a1234567'
const feed = { id, items: [
  { key: '1', title: 'Review', at: 5, kind: 'step', text: 'Joined' },
  { key: '2', title: 'Review', at: 15, kind: 'reply', text: 'My reply' },
  { key: '3', title: 'Review', at: 16, kind: 'working', text: 'Preparing' },
] }
test('only an opted-in reviewed integration with a revision for this agent can contribute', () => {
  const screen = { integration: 'studio', agentActivity: true as const }
  const slices = {studio:{agentActivity:{[id]:'rev'}}}
  assert.deepEqual(sourceKeys(id, [screen,screen], slices), [['studio','rev']])
  assert.deepEqual(sourceKeys('b1234567', [screen], slices), [])
  assert.deepEqual(sourceKeys(id, [{integration:'studio'}], slices), [])
  assert.deepEqual(sourceKeys(id, [], slices), [])
})
test('only active, host-authorized bundled activity reaches the agent, even with an old slice', () => {
  const data = {studio:{agentActivity:{[id]:'rev'}}}
  const published = { id:'studio', name:'Studio', line:'', running:true, agentActivity:true as const }
  assert.deepEqual(sourceKeys(id, [], data, [published]), [['studio','rev']])
  assert.deepEqual(sourceKeys(id, [], data, [{...published,running:false}]), [])
  assert.deepEqual(sourceKeys(id, [], data, [{...published,agentActivity:undefined}]), [])
  assert.deepEqual(sourceKeys('b1234567', [], data, [published]), [])
})
test('the durable timeline keeps normal turns in order and rejects foreign, duplicated or invalid rows', () => {
  const rows = activityRows('studio', id, feed)
  const existing = [{key:'user',at:2},{key:'end',at:10},{key:'later',at:20}]
  assert.equal(interleaveActivity(existing, [], r=>r.at),existing)
  assert.deepEqual(interleaveActivity(existing,rows,r=>r.at).map(r=>r.key),
    ['user','activity:studio:1','end','activity:studio:2','activity:studio:3','later'])
  assert.equal(rows[2].style,'working')
  assert.deepEqual(activityRows('studio','b1234567',feed),[])
  assert.deepEqual(activityRows('studio',id,{id,items:[feed.items[0],feed.items[0],{},null]}),rows.slice(0,1))
})
