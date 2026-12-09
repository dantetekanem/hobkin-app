import type { AutoresearchLaunchReceipt } from 'hobkin/src/cli/autoresearch-launch-contract.mjs'
import type { PreparedAutoresearch } from './store.ts'

/** The one mounted native form must certify its exact draft before focus. Never dispatch Start. */
export function focusPreparedAutoresearch(page: Document, draft: PreparedAutoresearch,
  drawn: (element: Element | null) => boolean, reachable: (element: HTMLElement) => boolean): AutoresearchLaunchReceipt | undefined {
  const forms = page.querySelectorAll('form[data-autoresearch-launch]')
  const form = forms.length === 1 ? forms[0] ?? null : null
  if (!form || !drawn(form) || form.getAttribute('data-autoresearch-launch') !== (draft.project ?? 'discuss') ||
      form.getAttribute('data-autoresearch-tier') !== draft.tier || form.getAttribute('data-autoresearch-cwd') !== draft.cwd) return
  const buttons = form.querySelectorAll<HTMLButtonElement>('button[data-autoresearch-start]')
  const start = buttons.length === 1 ? buttons[0] : undefined
  if (!start || start.disabled || start.getAttribute('aria-disabled') === 'true' || !drawn(start) || !reachable(start)) return
  start.focus()
  if (page.activeElement !== start) return
  return {project:draft.project,tier:draft.tier,cwd:draft.cwd}
}
