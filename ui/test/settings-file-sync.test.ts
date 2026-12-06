import { test } from 'node:test'
import assert from 'node:assert/strict'
import { SettingsSync } from '../src/features/settings/file-sync.ts'
import type { SettingsFile } from '#shared/protocol/ui-settings.ts'

function fixture(initial: Record<string, unknown>, values: SettingsFile['values']) {
  let ui = initial
  let file: SettingsFile = { version: '0', values }
  let conflict: SettingsFile | null = null
  const saves: unknown[] = [], problems: string[] = []
  const sync = new SettingsSync({
    local: () => ui, apply: next => { ui = next },
    read: async () => file,
    save: async (version, next) => {
      saves.push(next)
      if (conflict) { file = conflict; conflict = null }
      if (version !== file.version) return { saved: false, file }
      file = { version: String(Number(file.version) + 1), values: next }
      return { saved: true, file }
    },
    problem: message => problems.push(message),
  })
  return { sync, saves, problems, ui: () => ui, edit(next: typeof ui) { ui = next; sync.changed() },
    disk: () => file.values, conflict(next: typeof ui) { conflict = { version: '42', values: next } } }
}

test('migration seeds only missing preferences and edits during the first read survive', async () => {
  const f = fixture({ movement: 'lively', sound: true, typeFace: 'inter' }, { movement: 'still' })
  const opened = f.sync.refresh()
  f.edit({ movement: 'lively', sound: false, typeFace: 'inter' })
  await opened
  assert.deepEqual(f.ui(), { movement: 'still', sound: false, typeFace: 'inter' })
  assert.deepEqual(f.disk(), f.ui())
})

test('a stale writer rebases just its changed leaves onto the latest file, including nested edits', async () => {
  const initial = { sound: false, workingVerbs: { thinking: 'Think', running: 'Run' } }
  const f = fixture(initial, initial)
  await f.sync.refresh()
  f.conflict({ sound: true, workingVerbs: { thinking: 'Think', running: 'Gallop' } })
  f.edit({ ...initial, workingVerbs: { thinking: 'Muse', running: 'Run' } })
  await f.sync.refresh()
  assert.deepEqual(f.disk(), { sound: true, workingVerbs: { thinking: 'Muse', running: 'Gallop' } })
  assert.deepEqual(f.ui(), f.disk())
})

test('a change back to the old value while a save is in flight is still delivered', async () => {
  let ui = { sound: false } as Record<string, unknown>
  let file = { version: '0', values: ui }
  let didStart!: () => void, release!: () => void
  const saving = new Promise<void>(resolve => { didStart = resolve }), resume = new Promise<void>(resolve => { release = resolve })
  const sync = new SettingsSync({ local: () => ui, apply: v => { ui = v }, read: async () => file,
    save: async (version, values) => { didStart(); await resume; file = { version: version + '1', values }; return { saved: true, file } },
    problem: assert.fail,
  })
  await sync.refresh()
  ui = { sound: true }; sync.changed()
  const done = sync.refresh()
  await saving
  ui = { sound: false }; sync.changed()
  release(); await done
  assert.deepEqual(file.values, { sound: false })
})

test('manual file + legacy mirror: overlays the file, replays offline leaves after reload, never replaces broken JSON', async () => {
  const { UiSettingsFile } = await import('../../host/src/ui-settings-file.ts')
  const { mkdtempSync, rmSync, writeFileSync, readFileSync } = await import('node:fs')
  const { join } = await import('node:path')
  const { tmpdir } = await import('node:os')
  const root = mkdtempSync(join(tmpdir(), 'hobkin-window-settings-'))
  try {
    const file = new UiSettingsFile(root), path = join(root, 'ui-settings.json')
    writeFileSync(path, JSON.stringify({ movement: 'still', animationIdleSeconds: 45, workingVerbs: { thinking: 'Beans', running: 'Go' }, unknownNote: 'Keep on disk' }))
    let ui: Record<string, unknown> = { sound: true, movement: 'system' }, checkpoint: [boolean, string[][]] = [true, []]
    const problems: string[] = []
    const make = () => new SettingsSync({ local: () => ui, apply: values => { ui = values }, read: async () => file.read({}),
      save: async (version, values) => file.save({ version, values }), problem: reason => problems.push(reason),
      remember: (migrate, paths) => { checkpoint = [migrate, paths] },
    }, ...checkpoint)
    let sync = make()
    await sync.refresh()
    assert.equal(ui.movement, 'still'); assert.equal(ui.animationIdleSeconds, 45); assert.equal(ui.sound, true); assert.equal(ui.unknownNote, undefined)
    const saved = JSON.parse(readFileSync(path, 'utf8')); assert.equal(saved.unknownNote, 'Keep on disk')
    ui = { ...ui, animationIdleSeconds: 90, workingVerbs: { thinking: 'Snacking', running: 'Go' } }; sync.changed()
    writeFileSync(path, '{'); await sync.refresh()
    assert.ok(problems.length); assert.equal(readFileSync(path, 'utf8'), '{')
    writeFileSync(path, JSON.stringify({ ...saved, movement: 'lively', workingVerbs: { ...saved.workingVerbs, running: 'Zooming' } }))
    sync.stop(); sync = make(); await sync.refresh()
    assert.deepEqual(ui.workingVerbs, { thinking: 'Snacking', running: 'Zooming' }); assert.equal(ui.movement, 'lively')
    assert.equal(ui.animationIdleSeconds, 90); assert.equal(JSON.parse(readFileSync(path, 'utf8')).animationIdleSeconds, 90)
    writeFileSync(path, JSON.stringify({ ...saved, animationIdleSeconds: 120 })); await sync.refresh()
    assert.equal(ui.animationIdleSeconds, 120, 'main Hobkin can edit the JSON and refocus refreshes the choice')
    assert.deepEqual(checkpoint, [false, []]); assert.equal(JSON.parse(readFileSync(path,'utf8')).unknownNote,'Keep on disk')
    writeFileSync(path, '{}'); await sync.refresh(); assert.deepEqual(ui, {}, 'after migration, removing a field resets it')
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('the first hand-written verb list does not discard other legacy action lists', async () => {
  const f = fixture({ workingVerbs: { thinking: 'Hmm', running: 'Hopping', working: 'Nibbling' } }, { workingVerbs: { thinking: 'Planning' } })
  await f.sync.refresh()
  assert.deepEqual(f.disk(), { workingVerbs: { thinking: 'Planning', running: 'Hopping', working: 'Nibbling' } })
})
