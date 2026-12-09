import type { SavedJobSession } from '#shared/commands/registry.ts'
import type { SavedControl, SavedInspection } from '#shared/protocol/ui-drive-report.ts'

const selector = '[data-saved-step], summary[data-saved-fold], [data-saved-field], button[data-saved-control]'
const exposed = (node: HTMLElement) => node.isConnected && !node.closest('[hidden], [inert], [aria-hidden="true"], [data-ending-style], [data-base-ui-inert]') && (node.getAttribute('data-saved-fold') !== null || !node.closest('details:not([open])'))
const controls = (panel: HTMLElement) => [...panel.querySelectorAll<HTMLElement>(selector)].filter(exposed).map(node => {
  const button = node.getAttribute('data-saved-control')
  const left = node.getAttribute('data-step-left')
  const expanded = node.getAttribute('aria-expanded')
  const box = button ? node.closest<HTMLElement>('[data-saved-control-box]') : null
  const presses = box?.getAttribute('data-saved-presses') ?? null
  return {
    node, left, box, presses, button,
    kind: (button ?? node.getAttribute('data-saved-fold') ?? node.getAttribute('data-saved-field') ?? 'step') as SavedControl['kind'],
    step: Number(node.getAttribute('data-saved-step') ?? node.closest('[data-saved-step]')?.getAttribute('data-saved-step')),
    open: button ? expanded === 'true' || (expanded === null && left !== null) : node.parentElement?.tagName === 'DETAILS' ? (node.parentElement as HTMLDetailsElement).open : null,
  }
})

/** Only explicit saved-entry markers, native summaries and the saved-only component buttons participate. */
export function savedDrive(panel: HTMLElement, session: SavedJobSession, read: () => Promise<SavedJobSession>) {
  let observedOwner: unknown
  let seen: { node: HTMLElement; left: string|null; box: HTMLElement|null; presses: string|null; value: SavedControl }[] = []
  const current = () => controls(panel).map(control => {
    const role = (session.entries[control.step-1]?.message as {role?: unknown} | undefined)?.role
    const entryKind = role==='user' ? 'user' as const : role==='assistant' ? 'assistant' as const : role==='toolResult' ? 'tool-result' as const : 'other' as const
    return {...control,entryKind}
  }).filter(({button,box,presses,step})=>Number.isSafeInteger(step) && step > 0 && step <= session.entries.length && (!button || !!box && presses !== null && /^\d+$/.test(presses)))
  const contents = JSON.stringify(session)
  const same = (row: typeof seen[number], n: ReturnType<typeof current>[number]) => n.node===row.node && n.left===row.left && n.box===row.box && n.presses===row.presses && n.open===row.value.open && n.step===row.value.step && n.kind===row.value.kind
  return {
    async unchanged() { try { return JSON.stringify(await read()) === contents } catch { return false } },
    inspect(owner: unknown): SavedInspection {
      observedOwner = owner
      const nodes = current()
      seen = nodes.slice(0, 256).map(({node,left,box,presses,kind,step,open,entryKind}) => ({node,left,box,presses,value:{ref:crypto.randomUUID(),kind,step,open,entryKind}}))
      return {steps:session.entries.length, omitted:nodes.length-seen.length, controls:seen.map(row=>row.value)}
    },
    target(ref: string, owner: unknown) {
      if (owner !== observedOwner) return
      const found = seen.find(row=>row.value.ref===ref)
      const nodes = current()
      if (!found || seen.some(row=>!nodes.some(n=>same(row,n)))) return
      return found
    },
    changed(row: typeof seen[number]) {
      const {box,presses,value} = row
      if (!box || presses === null || !panel.contains(box) || !exposed(box)) return false
      const next = value.kind.endsWith('-more') ? Number(presses)+1 : value.kind.endsWith('-less') || value.open ? 0 : 1
      return box.getAttribute('data-saved-presses') === String(next)
    },
    clear() { seen=[]; observedOwner=undefined },
  }
}
