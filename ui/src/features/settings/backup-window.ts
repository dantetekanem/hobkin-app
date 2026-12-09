import type { BackupWindowAction } from 'hobkin/src/cli/backup-window-contract.mjs'
import type { BackupEntry } from '#shared/backup/types.ts'
import { focusMountedSettings, mountedSettingsTarget } from './section-navigation.ts'

export type MountedBackup = {
  owner: string
  selected(): BackupEntry | null
  select(entry: BackupEntry): boolean | 'waiting'
  cancel(): boolean
}
/** Registration belongs to the actual tile element and is removed on its unmount. */
export const mountedBackupTiles = new WeakMap<HTMLElement, MountedBackup>()
const same = (a: BackupEntry | null, b: BackupEntry) => a?.name === b.name && a.identity === b.identity && a.recoveryRevision === b.recoveryRevision

export async function driveMountedBackup(action: BackupWindowAction, page: Document, read: () => Promise<BackupEntry[]>, allow: () => boolean, drawn: (node: HTMLElement) => boolean, reachable: (node: HTMLElement) => boolean, route: () => void, observation: () => {screen:string;visible:boolean;overlay:string|null;overlayStack?:readonly string[];surface?:string}, settle: () => Promise<void>) {
  const ready = () => allow() && page.hasFocus() && !page.hidden
  const tile = () => mountedSettingsTarget(page,'backup')
  const dialog = (entry: BackupEntry, owner: string) => {
    const panels = [...page.querySelectorAll<HTMLElement>('[data-ui-drive-overlay="dialog"]')].filter(node => node.hasAttribute('data-open') && !node.hasAttribute('data-closed') && drawn(node))
    const view = observation()
    if (!view.visible || view.surface || view.overlay !== 'dialog' || view.overlayStack?.length !== 1 || panels.length !== 1) return undefined
    const panel = panels[0]!
    if (!reachable(panel) || [...page.querySelectorAll<HTMLElement>('[role="dialog"], [role="alertdialog"], dialog[open], [role="menu"], [role="listbox"]')].some(node => node !== panel && !node.matches('[data-agents-dock]') && drawn(node))) return undefined
    return panel.dataset.backupDialogOwner === owner && panel.dataset.backupDialogName === entry.name && panel.dataset.backupDialogIdentity === entry.identity && panel.dataset.backupDialogRevision === entry.recoveryRevision ? panel : undefined
  }
  const clear = () => { const view = observation(); return view.visible && !view.surface && !view.overlay && !view.overlayStack?.length }
  const fetch = async () => {
    const entries = (await read()).filter(item => item.name === action.name && item.identity === action.identity && item.recoveryRevision)
    return entries.length === 1 ? entries[0] : undefined
  }
  if (!ready()) return false
  if (observation().screen !== 'settings') {
    if (action.op !== 'open' || !clear()) return false
    route()
  }
  const initialTile = tile()
  const entry = await fetch()
  if (!entry || !ready() || initialTile && tile() !== initialTile) return false
  let owner = tile()
  // Wait for the Settings suspense boundary and native tile, which render after route intent.
  while (!owner && ready() && clear()) { await settle(); owner = tile() }
  const binding = owner && mountedBackupTiles.get(owner)
  if (!owner || !binding) return false
  const current = () => ready() && tile() === owner && owner.isConnected && mountedBackupTiles.get(owner) === binding && observation().screen === 'settings' && observation().visible && !observation().surface
  if (!current()) return false
  const selected = binding.selected()
  if (selected) {
    if (!same(selected,entry) || !dialog(entry,binding.owner)) return false
    if (action.op === 'cancel' && !binding.cancel()) return false
  } else {
    if (action.op === 'cancel' || !clear() || page.activeElement?.closest('[data-settings-root]') && page.activeElement.matches('input, textarea, [contenteditable="true"]') || !focusMountedSettings(page,'backup')) return false
    let result: ReturnType<MountedBackup['select']> = 'waiting'
    while (current() && clear() && drawn(owner) && result === 'waiting') {
      result = binding.select(entry)
      if (result === 'waiting') await settle()
    }
    if (result !== true) return false
  }
  while (current()) {
    if (action.op === 'open' ? same(binding.selected(),entry) && dialog(entry,binding.owner) : binding.selected() === null && clear()) {
      const fresh = await fetch()
      return !!fresh && same(fresh,entry) && current() && (action.op === 'open' ? same(binding.selected(),entry) && !!dialog(entry,binding.owner) : binding.selected() === null && clear())
    }
    await settle()
  }
  return false
}
