import assert from 'node:assert/strict'
import { test } from 'node:test'
import { hashLines } from '#shared/review/lines.ts'
import type { ReviewFileContents, ReviewNode } from '#shared/review/types.ts'
import { observations } from '../src/review/observations.ts'

function example(path: string, head: string, base = '', kind: 'code' | 'test' = 'code') {
  const file = { fileId: path, path, head, base, binary: false }
  const node: ReviewNode = { id: 'n', title: 'route', kind, change: 'modified', summary: '', subtitle: path, position: { x: 0, y: 0 },
    anchors: [head, base].flatMap((body, i) => {
      const endLine = body.split('\n').length
      return body ? [{ fileId: path, side: i ? 'deleted' as const : 'added' as const, startLine: 1, endLine, hash: hashLines(body, 1, endLine) }] : []
    }) }
  return { file, node }
}

test('only changed, anchored rules become observations, preserving types and both sides', () => {
  const { node, file } = example('feature.rb', 'case flags.raw\n[true, "true", "1"].include?(input)\nother.fetch(key, default)', 'case flags.name\n[true, "1"].include?(input)\nother.fetch(key, default)')
  const seen = observations([node], [file])
  assert.deepEqual(seen.map(({ node, line, side }) => [node, line, side]), [['n', 1, 'added'], ['n', 2, 'added'], ['n', 1, 'deleted'], ['n', 2, 'deleted']])
  assert.match(seen[1]!.text, /true.*"true".*"1"/)
  assert.doesNotMatch(seen[3]!.text, /"true"/)
  assert.deepEqual(observations([node], [{ ...file, head: 'case flags.forged', base: null }]), [])
  assert.deepEqual(observations([node], [{ ...file, binary: true }]), [])
})

test('a reader can distinguish booleans from text, and a display expectation from permission', () => {
  const flags = example('flags.rb', 'YES = [true, "true", "1"].freeze\nYES.include?(input)', '["1", true].include?(input)')
  const seen = observations([flags.node], [flags.file])
  assert.match(seen[0]!.plain!, /boolean true.*text “true”/)
  assert.match(seen.at(-1)!.plain!, /text “1”.*boolean true/)
  assert.match(seen.at(-1)!.plain!, /not.*text “true”/)
  const both = example('list.rb', '[true, "true"].include?(input)')
  assert.doesNotMatch(observations([both.node], [both.file])[0]!.plain!, /not.*text “true”/)
  const result = example('list.rb', 'accepted = [true].include?(value)\n[false].freeze')
  assert.match(observations([result.node], [result.file])[0]!.text, /Membership test/)
  const sample = example('plan_test.rb', 'plan.update_columns(flags: {})\nassert_equal "all", plan.reload.visible_to\nrefute member.can_edit?(plan)', '', 'test')
  const cases = observations([sample.node], [sample.file])
  assert.match(cases[0]!.plain!, /empty flags.*visible to.*“all”/)
  assert.match(cases[1]!.plain!, /member should not be able to edit the plan/)
  assert.equal(sample.node.status, undefined)
  assert.match(cases[0]!.contrast!, /“all”.*member.*edit.*plan/)
  for (const changed of ['refute member.can_edit?(other)', 'assert member.can_edit?(plan)', 'change!\nrefute member.can_edit?(plan)']) {
    const other = example('plan_test.rb', sample.file.head.replace('refute member.can_edit?(plan)', changed), '', 'test')
    assert.equal(observations([other.node], [other.file])[0]?.contrast, undefined)
  }
})

test('reads a concrete boundary from each individual test, never converts it into a run', () => {
  const { node, file } = example('access_test.rb', 'member.update!(confirm: false)\nassert_select ".info", text: member.name\nmember.update!(confirm: "true")\nassert_select ".info", text: member.name, count: 0', '', 'test')
  const seen = observations([node], [file])
  assert.deepEqual(seen.map(row => row.line), [1, 3])
  assert.match(seen[0]!.text, /false.*member.name.*present/)
  assert.match(seen[1]!.text, /"true".*member.name.*absent/)
  assert.match(seen[1]!.plain!, /text “true”.*name.*absent/)
  assert.equal(node.status, undefined)
  // A missing assertion after the second update cannot borrow the first expectation.
  const cut = example('access_test.rb', file.head.split('\n').slice(0, 3).join('\n'), '', 'test')
  assert.equal(observations([cut.node], [cut.file]).length, 1)
})

test('a display question requires a successful request and an assertion about the same record', () => {
  const body = `@member.update!(show_city: "false")
get directory_path(@member)
assert_response :success
assert_select ".info", text: @member.city, count: 0`
  const observe = (text: string) => {
    const { node, file } = example('directory_test.rb', text, '', 'test')
    return observations([node], [file])[0]
  }
  const fact = observe(body)
  assert.deepEqual(fact?.question, { text: 'Does the directory show the member’s city when “show city” is set to “false”?', quoted: 'false' })
  assert.equal(observe(body.replace('"false"', 'false'))?.question?.quoted, undefined)
  assert.match(fact!.plain!, /city absent/)
  for (const variant of [body.replace('@member.city', '@owner.city'), body.replace('(@member)', '(@other)'),
    body.replace('assert_response :success', ''), body.replace('get directory', 'get secret'), body.replace('get directory', 'get other_path(@member)\nget directory'),
    body.replace('count: 0', 'count: 2')]) assert.equal(observe(variant)?.question, undefined, variant)
})

test('no source prose, arbitrary literals, changed neighbors or unanchored spans', () => {
  const { node, file } = example('memo.rb', '# case user.deleted\n["private", "not-for-review"].include?(x)\napi_token = params.fetch(:secret, 1)\ncase flags.test')
  const safe = { ...node, anchors: [{ ...node.anchors[0]!, endLine: 3, hash: hashLines(file.head, 1, 3) }] }
  assert.deepEqual(observations([safe], [file]), [])
})

test('a callback checks the same entry it registered before removing it, not just a similar field', () => {
  const body = [
    'class Jobs { #active = new Map(); start(item) {',
    '  const token = {};',
    '  this.#active.set(item, token);',
    '  queue({ complete: () => {',
    '    if (this.#active.get(item) !== token) return;',
    '    this.#active.delete(item);',
    '    finish?.();',
    '  }});',
    '}}',
  ].join('\n')
  const read = (input: string) => {
    const { node, file } = example('jobs.js', input)
    return observations([node], [file])
  }
  const [guard] = read(body)
  assert.equal(guard?.line, 5)
  assert.match(guard!.text, /callback.*item.*marker/i)
  assert.match(guard!.contrast!, /replacement/i)
  assert.doesNotMatch(guard!.text, /token|finish/)
  for (const [from, to] of [
    ['get(item)', 'get(other)'], ['delete(item)', 'delete(other)'], ['!==', '==='],
    ['const token', 'let token'], ['complete: ()', 'complete: (token)'],
    ['.set(item', '.set(other'], ['#active.delete', 'other.delete'],
    ['return;', 'return finish();'], ['.get(item)', '.get(item, 1)'],
  ] as const) assert.deepEqual(read(body.replace(from, to)), [], to)
  const { node, file } = example('jobs.js', body)
  node.anchors[0] = { ...node.anchors[0]!, startLine: 4, hash: hashLines(body, 4, 9) }
  assert.deepEqual(observations([node], [file]), [], 'registration must be on the same verified anchor')
})

test('an early return after await separates a running action from its follow-up', () => {
  const { node, file } = example('worker.ts', 'await job.flush();\nif (this.phase !== \'running\' || job.done) return;\nthis.queue.shift();')
  const seen = observations([node], [file])
  assert.match(seen[0]!.text, /job.flush.*phase.*job.done.*queue.shift/)
  assert.equal(seen[0]!.node, node.id)
})

test('a huge comparison neither indexes every blob nor emits a claim that the sample is complete', () => {
  let reads = 0
  const { node, file } = example('read.rb', 'case order.age')
  const files: ReviewFileContents[] = Array.from({ length: 100_000 }, (_, index) => ({ ...file, fileId: `f${index}`, get head() { reads++; return file.head } }))
  const seen = observations([node], files)
  assert.deepEqual(seen, [])
  assert.equal(reads, 0)
})

test('explains exactly which cheaper alternative loses information and shows the explicit exception inputs', () => {
  const { node, file } = example('limits.rb', 'option = limits.fetch(key, default)\noption = default if option.nil? && allow_null')
  const rows = observations([node], [file])
  assert.match(rows[0]!.contrast ?? '', /\|\|.*false/)
  const fixture = example('limits_test.rb', 'values = { daily: nil, yearly: false, active: nil }\nrecord.update_columns(limits: record.limits.merge(values))\nrecord.reload\nassert_limit true, record, :daily\nassert_limit false, record, :yearly\nassert_limit false, record, :active', '', 'test')
  const cases = observations([fixture.node], [fixture.file])
  assert.deepEqual(cases.map(c => c.line), [4, 5, 6])
  assert.match(cases[0]!.text, /daily.*nil.*true/)
  assert.match(cases[1]!.text, /yearly.*false.*false/)
  assert.match(cases[2]!.text, /active.*nil.*false/)
})

test('a late action, direct decrement and gate preserve which operand is which', () => {
  const lock = example('balance.rb', 'update!(amount: self.amount - amount)')
  assert.match(observations([lock.node], [lock.file])[0]!.text, /self.amount.*minus.*amount/)
  const { node, file } = example('cycle.js', 'return this.active() && unit.ready && unit.moves > 0;')
  assert.match(observations([node], [file])[0]!.text, /active.*unit.ready.*unit.moves/)
  const uncertain = example('cycle.js', "// await a.b();\nif (this.phase !== 'open' || job.done) return;\nthis.submit();")
  const guard = observations([uncertain.node], [uncertain.file])
  assert.equal(guard[0]?.contrast, undefined)
  assert.doesNotMatch(guard[0]!.text, /a\.b|wait/)
})

test('guard analysis requires an actual return before the update, not a template, a nested return or a comment', () => {
  const fixture = (guard: string) => example('send.ts', `async function validate() {\n const data = await fetchStatus();\n ${guard}\n this.store.total = data.total\n}`)
  const valid = fixture('if (!data.accepted || data.valid !== true) { reset(); return }')
  const seen = observations([valid.node], [valid.file])
  assert.match(seen[0]!.text, /data.accepted.*data.valid.*true.*this.store.total/)
  for (const decoy of ['if (!data.accepted) { consume(() => { return }) }', '/*\nif (!data.accepted) return;\n*/', 'const text = `\nif (!data.accepted) return;\n`', 'if (!data.accepted) { throw reason }']) {
    const invalid = fixture(decoy)
    assert.deepEqual(observations([invalid.node], [invalid.file]), [])
  }
})

test('structured serialization cites keys, never the payload; omitted properties are not assumed safe', () => {
  const { node, file } = example('emit.ts', 'function emit(item) {\ntry { publish(JSON.stringify({ kind: "private", outcome: item })) } catch {}\nreturn item\n}')
  const seen = observations([node], [file]).map(row => row.text).join(' ')
  assert.match(seen, /kind.*outcome/)
  assert.match(seen, /publish.*catch/)
  assert.doesNotMatch(seen, /private/)
})

test('a shared variable in a server status branch names the exact decision behind a response', () => {
  const { node, file } = example('send.rb', 'render json: record, status: record[:valid] ? :ok : :bad_request')
  assert.match(observations([node], [file])[0]!.text, /valid.*ok.*bad_request/)
})

test('a partial replacement cannot leave a one-sided comparison or a fake rule in a literal', () => {
  const pair = example('tags.rb', 'case user.tags', 'case user.names')
  assert.deepEqual(observations([pair.node], [{ ...pair.file, head: 'case user.labels' }]), [])
  const fake = example('tags.rb', 'text = <<~BLOCK\ncase user.injected\nBLOCK')
  assert.deepEqual(observations([fake.node], [fake.file]), [])
})

test('explicit empty input and a refused update disambiguate two expectations on the same field', () => {
  const sample = example('plan_test.rb', 'refute plan.update(flags: plan.flags.except("audience"))\nassert_equal "limited", plan.reload.audience\nplan.update_columns(flags: {})\nassert_equal "all", plan.reload.audience', '', 'test')
  const seen = observations([sample.node], [sample.file])
  assert.match(seen[0]!.text, /audience.*reject/)
  assert.match(seen[2]!.text, /empty.*flags.*all/)
})

test('an unrelated heredoc cannot become code or hide real rules after its terminator', () => {
  const sample = example('report.rb', 'text = <<~DOC\ncase fake.input\n  DOC\ncase account.active')
  const seen = observations([sample.node], [sample.file])
  assert.deepEqual(seen.map(row => row.line), [4])
})

test('short-circuit and recovery describe local side effects rather than assuming the process succeeds', () => {
  const { node, file } = example('lot.rb', `return { valid: false } unless amount.is_a?(Integer) && amount.positive?
cart.with_lock(requires_new: true) do
  next { accepted: false } unless take_lock && self.available >= amount
  if self.available > amount
    update!(available: self.available - amount)
  else
    destroy!
  end
end
rescue ActiveRecord::RecordInvalid
  cart.reload
end
def take_lock
  lock!
rescue ActiveRecord::RecordNotFound
  false
end`)
  const text = observations([node], [file]).map(row => row.text).join(' ')
  assert.match(text, /positive.*Integer.*locks.*cart.*take_lock.*available.*amount/)
  assert.match(text, /greater than.*amount.*destroy!/)
  assert.match(text, /RecordInvalid.*reload.*cart/)
  assert.match(text, /take_lock.*lock!.*RecordNotFound.*false/)
})

test('a compound guard cannot mistake an explicit false flag for permission', () => {
  const { node, file } = example('access.ts', `function allow(record) { return this.online() && record.ready && record.budget > 0 }`)
  assert.match(observations([node], [file])[0]!.text, /online.*ready.*truthy.*budget.*exceeds/)
})

test('a status passed only under a guard is not presented as unconditional', () => {
  const { node, file } = example('order.ts', `if (order.stock === 0) {
  this.finish(order, 'depleted')
  return
}
order.ready = true`)
  const seen = observations([node], [file]).map(row => row.text)
  const effects = seen.filter(text => text.includes('depleted'))
  assert.equal(effects.length, 1)
  assert.match(effects[0]!, /stock.*0.*finish.*depleted.*ready/)
})
