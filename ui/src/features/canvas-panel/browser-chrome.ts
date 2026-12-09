import { useContext, useLayoutEffect, useRef } from 'react'
import { CanvasToolbarContext } from './toolbar.tsx'
import { browserChromeControls, type BrowserChromeAction, type BrowserChromeReceipt } from '../../../../packages/hobkin/src/cli/browser-chrome-contract.mjs'

type Control = 'address' | 'password' | 'dismiss-choices' | 'dismiss-status'
type DismissControl = Extract<BrowserChromeAction, {op:'dismiss'}>['control']
type Entry = { owner: string; key: string; id: Control; node: HTMLElement; ready: boolean; stamp: string; invoke?: () => void }
const mounted = new Set<Entry>()
const revisions = new Map<string, { signature: string; revision: string }>()
const nonce = () => crypto.randomUUID().replaceAll('-', '')

export function registerBrowserChrome(entry: Omit<Entry, 'stamp'>) {
  const registration = {...entry, stamp: nonce()}
  mounted.add(registration)
  return () => { mounted.delete(registration) }
}

/** Explicit React-owned chrome controls only. No page selector, value, credential, click or picker callback. */
export function useBrowserChrome<T extends HTMLElement>(id: Control | undefined, ready: boolean, invoke?: () => void) {
  const scope = useContext(CanvasToolbarContext)
  const ref = useRef<T>(null)
  useLayoutEffect(() => {
    if (!scope || !id || !ref.current) return
    return registerBrowserChrome({ ...scope, id, node: ref.current, ready, ...(invoke ? {invoke} : {}) })
  }, [scope?.owner, scope?.key, id, ready, invoke])
  return ref
}

export function inspectBrowserChrome(action: BrowserChromeAction, owner: string, key: string, usable: (node: HTMLElement) => boolean, mayAct: () => boolean, lifetime: string): BrowserChromeReceipt | 'stale' | 'unavailable' {
  const actionOwner = action.owner === 'main' ? 'main' : action.owner.startsWith('durable:') ? action.owner.slice(8) : null
  if (actionOwner !== owner) return 'unavailable'
  const available = (entry: Entry) => mounted.has(entry) && entry.ready && (entry.id !== 'dismiss-choices' && entry.id !== 'dismiss-status' || typeof entry.invoke === 'function') && entry.node.isConnected && !entry.node.matches(':disabled, [aria-disabled="true"]') && usable(entry.node)
  const candidates = [...mounted].filter(entry => entry.owner === owner && entry.key === key && available(entry))
  const selected = browserChromeControls.map(id => {
    const rows = candidates.filter(entry => entry.id === id)
    return rows.length === 1 ? rows[0] : undefined
  })
  const signature = JSON.stringify([lifetime, key, ...selected.map(row => row?.stamp)])
  let held = revisions.get(owner)
  if (!held || held.signature !== signature) {
    held = {signature, revision: nonce()}
    revisions.set(owner, held)
  }
  const result: BrowserChromeReceipt = {owner: action.owner, revision: held.revision, controls: browserChromeControls.map((id, i) => ({id, state: !selected[i] ? 'unavailable' : id === 'address' ? 'focus' : id === 'password' ? 'human-only' : id === 'dismiss-choices' || id === 'dismiss-status' ? 'dismiss-only' : 'unavailable'})), receipt: null}
  if (!mayAct()) return 'stale'
  if (action.op === 'status') return result
  if (action.revision !== held.revision) return 'stale'
  const row = selected[browserChromeControls.indexOf(action.control)]
  if (!row || !available(row)) return 'unavailable'
  if (!mayAct() || !available(row)) return 'stale'
  if (action.op === 'dismiss') {
    if ((row.id !== 'dismiss-choices' && row.id !== 'dismiss-status') || !row.invoke) return 'unavailable'
    revisions.delete(owner)
    mounted.delete(row)
    if (!mayAct() || !row.node.isConnected || row.node.matches(':disabled, [aria-disabled="true"]') || !usable(row.node)) return 'stale'
    row.invoke()
    return {...result, receipt: {control: row.id as DismissControl, status: 'dismissed-local-state'}}
  }
  if (row.id === 'address') {
    row.node.focus({ preventScroll: true })
    revisions.delete(owner)
    if (!mayAct() || !row.node.isConnected || row.node.ownerDocument.activeElement !== row.node || !usable(row.node)) return 'stale'
  }
  return {...result, receipt: {control: row.id, status: row.id === 'address' ? 'focused-for-human' : 'human-handoff'}}
}
