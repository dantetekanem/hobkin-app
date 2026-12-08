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
    disk: () => file.values, conflict(next: typeof ui) { conflict = { version: '42', values: next } },
    replace(revision: string, values: typeof ui) { file = { version: revision, values } } }
}

test('migration seeds only missing preferences and edits during the first read survive', async () => {
  const f = fixture({ movement: 'lively', sound: true, typeFace: 'inter' }, { movement: 'still' })
  const opened = f.sync.refresh()
  f.edit({ movement: 'lively', sound: false, typeFace: 'inter' })
  await opened
  assert.deepEqual(f.ui(), { movement: 'still', sound: false, typeFace: 'inter' })
  assert.deepEqual(f.disk(), f.ui())
})

test('explicit refresh certifies the exact live revision without writing or stealing pending edits', async () => {
  const f = fixture({ sound: false }, { sound: false })
  assert.equal(f.sync.canObserve, false, 'must hydrate before any observation')
  await f.sync.refresh()
  assert.equal(f.sync.canObserve, true)
  f.replace('external', { sound: true })
  const verify = (values: Record<string, unknown>) => values.sound === f.ui().sound
  assert.equal(await f.sync.applyVersion('old', () => true, verify), 'stale')
  assert.equal(f.ui().sound, false)
  assert.equal(await f.sync.applyVersion('external', () => false, verify), 'unavailable')
  assert.equal(await f.sync.applyVersion('external', () => true, verify), 'applied')
  assert.equal(f.ui().sound, true)
  assert.equal(f.saves.length, 0)
  f.edit({ sound: false })
  assert.equal(f.sync.canObserve, false, 'unsent edits are not an observing authority')
  assert.equal(await f.sync.applyVersion('external', () => true, verify), 'pending')
  assert.equal(f.ui().sound, false)
  await f.sync.refresh()
  assert.deepEqual(f.disk(), { sound: false })
  assert.equal(f.sync.canObserve, true)
})

test('explicit refresh cannot adopt pending legacy choices or claim an unconfirmed live adapter', async () => {
  const f = fixture({ sound: false, movement: 'lively' }, { sound: true })
  assert.equal(await f.sync.applyVersion('0', () => true, () => true), 'pending')
  assert.deepEqual(f.ui(), { sound: false, movement: 'lively' })
  assert.equal(f.saves.length, 0)
  await f.sync.refresh()
  f.replace('external', { sound: false, movement: 'still' })
  assert.equal(await f.sync.applyVersion('external', () => true, () => true, () => false), 'pending')
  assert.equal(f.ui().movement, 'lively')
  assert.equal(await f.sync.applyVersion('external', () => true, () => false), 'unavailable')
})

test('explicit refresh refuses a read while the window is changed or disconnects', async () => {
  let ui = { sound: false }, available = true
  let release!: () => void
  const waiting = new Promise<void>(resolve => { release = resolve })
  const sync = new SettingsSync({ local: () => ui, apply: values => { ui = { sound: values.sound === true } },
    read: async () => { await waiting; return { version: 'external', values: { sound: true } } },
    save: async () => { throw Error('Unexpected write') }, problem: assert.fail,
  }, false)
  const applied = sync.applyVersion('external', () => available, () => true)
  assert.equal(await sync.applyVersion('external', () => available, () => true), 'pending')
  available = false
  release()
  assert.equal(await applied, 'unavailable')
  assert.equal(ui.sound, false)
})

test('an edit during an explicit read remains pending until the independently requested sync', async () => {
  let ui: Record<string, unknown> = { sound: false, movement: 'lively' }
  let file: SettingsFile = { version: 'external', values: { sound: true, movement: 'lively' } }
  let release!: () => void
  const waiting = new Promise<void>(resolve => { release = resolve })
  let saves = 0
  const sync = new SettingsSync({ local: () => ui, apply: values => { ui = values }, read: async () => { await waiting; return file },
    save: async (version, values) => { assert.equal(version, file.version); saves++; file = { version: 'next', values }; return { saved: true, file } },
    problem: assert.fail,
  }, false)
  const exact = sync.applyVersion('external', () => true, values => values.sound === ui.sound)
  ui = { ...ui, movement: 'still' }; sync.changed()
  const ordinary = sync.refresh()
  release()
  assert.equal(await exact, 'pending')
  await ordinary
  assert.deepEqual(file.values, { sound: true, movement: 'still' })
  assert.equal(saves, 1)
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
