import assert from 'node:assert/strict'
import { test } from 'node:test'
import { cases, caseProbes } from '../src/precedents.ts'

// Synthetic snippets, not copied project code or a claim about model accuracy.
// The control changes a related concept without exercising the failure mechanism.
const replay: [string, string, string][] = [
  ['rust-lang/rust#134679', 'remove_readonly_file(path, win32)', 'draw_readonly_label(path)'],
  ['rust-lang/rust#132597', 'drop(key); resume_unwind(payload)', 'drop(item)'],
  ['rust-lang/cargo#14430', 'registry.metadata_with_credentials()', 'registry.metadata()'],
  ['rust-lang/cargo#15419', 'for dir in submodules { repository_status(dir)?; }', 'print_submodule_name()'],
  ['rust-lang/cargo#15534', 'gix::status(workspace, allow_dirty)', 'workspace.packages()'],
  ['BurntSushi/ripgrep#2000', 'mmap(file_len as usize)', 'file_len()'],
  ['BurntSushi/ripgrep#3592', 'expand_tilde(path)', 'normalize_path(path)'],
  ['microsoft/vscode#344133', 'await restoreCheckpoint(workingCopy)', 'await listCheckpoints()'],
  ['microsoft/playwright#42333', 'parseNegativeArg(token)', 'formatNegativeAmount(amount)'],
  ['microsoft/TypeScript#62501', 'filterMissingDiscriminant(union)', 'filterMissingFiles(names)'],
  ['microsoft/playwright#43713', 'afterAll(() => test.skip(true))', 'test.skip(true)'],
  ['rails/rails#38119', 'fresh_when(etag: collection.cache_key)', 'render_collection(items)'],
  ['discourse/discourse#9830', 'backup.copy_to(key); old_key.delete', 'backup.upload(key)'],
  ['discourse/discourse#36922', 'groups.limit(20).includes(:users)', 'groups.rename(key)'],
  ['ruby/ruby#6441', 'macos_initialize_before_fork()', 'initialize_local_config()'],
]

test('every local training case has distinct provenance and a reproducible positive and control', () => {
  assert.deepEqual(cases.map(c => c.id).sort(), replay.map(([id]) => id).sort())
  for (const example of cases) {
    assert.ok(example.sources.length > 0)
    for (const source of example.sources) assert.match(source, /^(?:https:\/\/|#(?:discussion_r|issuecomment-|pullrequestreview-)\d+$)/)
    assert.match(example.commits.landed, /^[a-f0-9]{40}$/)
    for (const sha of Object.values(example.commits)) assert.match(sha, /^[a-f0-9]{40}$/)
    assert.ok(example.review && example.evidence && example.limits && example.invariant && example.reopen && example.check)
  }
  for (const [id, treatment, control] of replay) {
    const match = caseProbes([{ id: 'part', code: '+' + treatment }])
    assert.deepEqual(match.map(p => p.case), [id], treatment)
    assert.deepEqual(caseProbes([{ id: 'part', code: '+' + control }]), [], control)
    assert.deepEqual(Object.keys(match[0]!).sort(), ['case', 'check', 'node'])
  }
})

test('no transfer from unchanged context, prose, a pair split across nodes or a single word', () => {
  assert.deepEqual(caseProbes([
    { id: 'context', code: ' mmap(file_len as usize)\n+drawLabel()' },
    { id: 'comment', code: '+ // afterAll skip tests' },
    { id: 'comment-ruby', code: '-# etag cache key' },
    { id: 'a', code: '+skip()' }, { id: 'b', code: '+afterAll()' },
    { id: 'c', code: '+skipper(afterAll)' },
  ]), [])
})

test('removed guards matter too; probes are bounded, stable and deduplicated across nodes', () => {
  const probes = caseProbes(replay.flatMap(([id, line]) => [{ id, code: '-' + line }, { id: 'repeat', code: '+' + line }]))
  assert.equal(probes.length, 3)
  assert.equal(new Set(probes.map(p => p.case)).size, 3)
  assert.equal(probes[0]?.node, 'rust-lang/rust#134679')
  assert.ok(JSON.stringify(probes).length < 1200)
})
