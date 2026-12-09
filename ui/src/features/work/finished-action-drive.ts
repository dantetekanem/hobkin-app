import { finishedMenuId } from '#shared/protocol/finished-action-navigation.ts'

type Options = {
  page: Document; key: string; project: string; head: string; verb: string; version: string; expires: number
  drawn: (node: Element | null | undefined) => node is HTMLElement
  reachable: (node: HTMLElement) => boolean
  mayAct: () => boolean
  /** The only activation allowed here is of the row's ordinary More menu trigger. */
  clickTrigger: (node: HTMLElement) => boolean
  now?: () => number
}
const unique = (scope: ParentNode, selector: string, attr: string, value: string) => {
  const nodes = [...scope.querySelectorAll<HTMLElement>(selector)].filter(node => node.getAttribute(attr) === value)
  return nodes.length === 1 ? nodes[0] : undefined
}
const unavailable = (node: HTMLElement) => !node.isConnected || node.matches(':disabled, [aria-disabled="true"], [data-disabled]') || Boolean(node.closest('[hidden], [data-ending-style]'))

/** Request-local mounted selection. No action item is clicked, no confirmation armed, no text entered.
 * Once a mount was observed, replacement (even with identical labels, key and version) invalidates it. */
export function makeFinishedActionMenu(options: Options) {
  const { page, key, project, head, version, verb, expires, drawn, reachable, clickTrigger, mayAct, now = Date.now } = options
  const id = finishedMenuId(verb)
  let row: HTMLElement | undefined, trigger: HTMLElement | undefined, popup: HTMLElement | undefined, item: HTMLElement | undefined
  let asked = false, failed = false
  let detail: HTMLElement | undefined, inline: HTMLElement | undefined
  const valid = () => !failed && !!id && now() < expires && mayAct()
  const rowIsExact = (candidate: HTMLElement, marker = 'data-work-action-row') => candidate.isConnected && candidate.getAttribute(marker) === key && candidate.getAttribute('data-work-action-project') === project && candidate.getAttribute('data-work-head') === head && candidate.getAttribute('data-work-action-version') === version
  const exactTrigger = (candidate: HTMLElement) => unique(candidate, '[data-work-action-trigger]', 'data-work-action-trigger', key)
  const pinned = () => !!row && !!trigger && rowIsExact(row) && !unavailable(trigger) && exactTrigger(row) === trigger && trigger.getAttribute('data-work-action-version') === version
  return {
    /** Upper layer's line has no Reply menu option; its expanded card does have the native Reply/Ask button. */
    focusInline(layer: HTMLElement, candidate: HTMLElement): boolean {
      if (!valid() || id !== 'reply' || !rowIsExact(layer) || layer.getAttribute('aria-expanded') !== 'true' || !rowIsExact(candidate, 'data-work-action-inline-row') || row && row !== layer || detail && detail !== candidate) { failed = true; return false }
      row = layer; detail = candidate
      const candidateButton = unique(candidate, '[data-work-action-inline]', 'data-work-action-inline', verb)
      if (!candidateButton || inline && inline !== candidateButton || unavailable(candidateButton) || candidateButton.getAttribute('aria-expanded') !== 'false') { failed = true; return false }
      inline = candidateButton
      if (!drawn(inline) || !reachable(inline)) inline.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' })
      if (!valid() || !rowIsExact(layer) || layer.getAttribute('aria-expanded') !== 'true' || !rowIsExact(candidate, 'data-work-action-inline-row') || unique(candidate, '[data-work-action-inline]', 'data-work-action-inline', verb) !== inline || unavailable(inline) || inline.getAttribute('aria-expanded') !== 'false') { failed = true; return false }
      if (!drawn(inline) || !reachable(inline)) return false
      if (page.activeElement === inline) return true
      inline.focus({ preventScroll: true })
      return false
    },
    open(candidate: HTMLElement): boolean {
      if (!valid() || !rowIsExact(candidate) || (row && row !== candidate)) { failed = true; return false }
      const candidateTrigger = exactTrigger(candidate)
      if (!candidateTrigger || (trigger && trigger !== candidateTrigger)) { failed = true; return false }
      row = candidate; trigger = candidateTrigger
      if (!pinned()) { failed = true; return false }
      if (asked || trigger.getAttribute('aria-expanded') === 'true') return false
      if (!drawn(trigger) || !reachable(trigger)) trigger.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' })
      if (!valid() || !pinned() || !drawn(trigger) || !reachable(trigger)) return false
      // Only this exact native menu, never any menu item or row's default action.
      asked = true
      if (!clickTrigger(trigger)) { failed = true; return false }
      return true
    },
    focus(): boolean {
      if (!valid() || !asked || !pinned() || !trigger || trigger.getAttribute('aria-expanded') !== 'true') { failed = true; return false }
      const mount = trigger.getAttribute('data-work-action-mount')
      if (!mount) { failed = true; return false }
      const candidatePopup = unique(page, '[data-work-action-popup]', 'data-work-action-popup', mount)
      if (!candidatePopup || (popup && popup !== candidatePopup)) { failed = true; return false }
      popup = candidatePopup
      if (popup.getAttribute('data-work-try-popup') !== key || popup.getAttribute('data-work-action-version') !== version || unavailable(popup)) { failed = true; return false }
      if (!drawn(popup) || !reachable(popup)) return false
      const candidateItem = unique(popup, '[data-work-action-option]', 'data-work-action-option', id!)
      if (!candidateItem || (item && item !== candidateItem) || unavailable(candidateItem) || candidateItem.getAttribute('data-work-action-armed') !== 'false') { failed = true; return false }
      item = candidateItem
      // Scrolling to the exact choice is navigation, not selection or activation.
      if (!drawn(item) || !reachable(item)) item.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' })
      if (!valid() || !pinned() || trigger.getAttribute('aria-expanded') !== 'true' || unique(page, '[data-work-action-popup]', 'data-work-action-popup', mount) !== popup || unavailable(popup) || popup.getAttribute('data-work-action-version') !== version || unique(popup, '[data-work-action-option]', 'data-work-action-option', id!) !== item || unavailable(item) || item.getAttribute('data-work-action-armed') !== 'false') { failed = true; return false }
      if (!drawn(item) || !reachable(item)) return false
      if (page.activeElement === item) return true
      item.focus({ preventScroll: true })
      return false // only a later, still exact mounted observation constitutes the handoff
    },
  }
}

/** The mounted native ReplyBox owns its controlled input. A narrow registration avoids synthesizing
 * keyboard or input events (which are user takeover signals), and can only fill an empty draft. */
const draftWriters = new WeakMap<HTMLTextAreaElement, (note: string) => boolean>()
export function mountFinishedDraft(field: HTMLTextAreaElement, write: (note: string) => boolean) {
  draftWriters.set(field, write)
  return () => { if (draftWriters.get(field) === write) draftWriters.delete(field) }
}
export function enterFinishedDraft(field: HTMLTextAreaElement, note: string): boolean {
  if (field.value !== '' || field.disabled || !field.isConnected) return false
  return draftWriters.get(field)?.(note) === true
}

/** Request-local identity for opening only the native reply toggle; no menu effect can pass here. */
export function makeFinishedDraft(note: string, verb: string, valid: () => boolean, present: (node: HTMLElement) => boolean, click: (node: HTMLElement) => boolean, page: Document) {
  let owner: HTMLElement | undefined, button: HTMLElement | undefined, field: HTMLTextAreaElement | undefined
  let opened = false, written = false, failed = false
  return (row: HTMLElement): boolean => {
    const candidate = unique(row, '[data-work-action-inline]', 'data-work-action-inline', verb)
    if (failed || !valid() || owner && owner !== row || !candidate || button && candidate !== button || unavailable(candidate)) { failed = true; return false }
    owner = row; button = candidate
    const fields = [...row.querySelectorAll<HTMLTextAreaElement>('textarea[data-work-action-draft]')]
    if (!opened) {
      if (button.getAttribute('aria-expanded') !== 'false' || fields.length) { failed = true; return false }
      if (!present(button)) return false
      if (!valid() || !click(button)) { failed = true; return false }
      opened = true
      return false
    }
    if (!field && !fields.length && button.getAttribute('aria-expanded') === 'true') return false
    if (button.getAttribute('aria-expanded') !== 'true' || fields.length !== 1 || field && field !== fields[0]) { failed = true; return false }
    field = fields[0]!
    if (unavailable(field) || !present(field) || !valid()) return false
    if (!written) {
      written = enterFinishedDraft(field, note)
      if (!written) failed = true
      return false
    }
    if (field.value !== note) return false // React must commit the controlled draft before any receipt
    if (page.activeElement === field) return true
    field.focus({ preventScroll: true })
    return false
  }
}
