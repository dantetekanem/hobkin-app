import { expect, test } from 'bun:test'
import { focusMountedSettings, mountedSettingsTarget, settingsSection } from '../src/features/settings/section-navigation.ts'

function fixture() {
  let activeScreen = 'settings', mounted = true, visible = true, focusWorks = true, duplicate = false, foreground = true
  let active: HTMLElement | null = null
  const bounds = { top: 0, left: 0, right: 100, bottom: 100, height: 100 }
  const doc = {
    hasFocus: () => foreground, hidden: false,
    defaultView: { innerWidth: 100, innerHeight: 100, getComputedStyle: () => ({ opacity: visible ? '1' : '0' }) },
    get activeElement() { return active },
    querySelector: () => activeScreen === 'settings' ? { querySelectorAll: () => mounted ? [root] : [] } : null,
  } as unknown as Document
  const root = {
    scrollTop: 0, isConnected: true, ownerDocument: doc, parentElement: null,
    getClientRects: () => [bounds], getBoundingClientRect: () => bounds,
    closest: (selector: string) => selector === '[data-settings-root]' ? root : null,
    querySelectorAll: () => duplicate ? [target, target] : [target],
    focus: () => { if (focusWorks) active = root as unknown as HTMLElement },
  }
  const target = {
    isConnected: true, ownerDocument: doc, parentElement: root,
    getClientRects: () => [bounds], getBoundingClientRect: () => bounds,
    getAttribute: (attribute: string) => attribute === 'aria-label' ? 'Sound' : null,
    closest: (selector: string) => selector === '[data-settings-root]' ? root : null,
    focus: () => { if (focusWorks) active = target as unknown as HTMLElement },
  }
  return { doc, root, target, setScreen: (s: string) => activeScreen = s, unmount: () => { mounted = false }, hide: () => { visible = false },
    refuseFocus: () => { focusWorks = false; active = null }, duplicate: () => { duplicate = true }, background: () => { foreground = false } }
}

test('section navigation requires a closed section and the exact committed active Settings card', () => {
  const f = fixture()
  expect(settingsSection('sound')).toBe(true)
  expect(settingsSection('Sound')).toBe(false)
  expect(settingsSection('__proto__')).toBe(false)
  expect(mountedSettingsTarget(f.doc, 'sound')).toBe(f.target as unknown as HTMLElement)
  expect(focusMountedSettings(f.doc, 'browser')).toBe(false)
  expect(focusMountedSettings(f.doc, 'sound')).toBe(true)
  expect(f.doc.activeElement).toBe(f.target as unknown as HTMLElement)
  f.setScreen('work')
  expect(focusMountedSettings(f.doc, 'sound')).toBe(false)
  f.setScreen('settings')
  f.unmount()
  expect(focusMountedSettings(f.doc, 'sound')).toBe(false)
})

test('a hidden, duplicated or unfocused target cannot produce a navigation receipt', () => {
  const hidden = fixture(); hidden.hide()
  expect(focusMountedSettings(hidden.doc, 'sound')).toBe(false)
  const ambiguous = fixture(); ambiguous.duplicate()
  expect(focusMountedSettings(ambiguous.doc, 'sound')).toBe(false)
  const background = fixture(); background.background()
  expect(focusMountedSettings(background.doc, 'sound')).toBe(false)
  const denied = fixture(); denied.refuseFocus()
  expect(focusMountedSettings(denied.doc, 'sound')).toBe(false)
  expect(focusMountedSettings(denied.doc)).toBe(false)
})
