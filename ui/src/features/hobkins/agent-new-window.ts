import { isAgentNewAction, type AgentNewAction, type AgentNewReceipt } from 'hobkin/src/cli/agent-new-window-contract.mjs'
import { useNewHobkin } from './store.ts'
import type { UiDriveObservation } from '@/app/ui-drive.ts'

type Drawn = (node: Element | null | undefined, coveredOverlay?: boolean) => node is HTMLElement

/** Open or cancel the native NewHobkin form without ever submitting or starting an agent. */
export async function driveMountedAgentNew(
  action: AgentNewAction,
  page: Document,
  current: () => boolean,
  drawn: Drawn,
  reachable: (node: HTMLElement) => boolean,
  observe: () => UiDriveObservation,
  wait: () => Promise<void>,
): Promise<AgentNewReceipt | false> {
  if (!isAgentNewAction(action) || !current()) return false

  const soleFormDialog = () => {
    const forms = [...page.querySelectorAll<HTMLElement>('form[data-launch-hints]')].filter(node => drawn(node))
    if (forms.length !== 1) return null
    const form = forms[0]!
    const dialog = form.closest<HTMLElement>('[role="dialog"], [role="alertdialog"], dialog[open]')
    if (!dialog || !drawn(dialog)) return null
    const dialogs = [...page.querySelectorAll<HTMLElement>('[role="dialog"], [role="alertdialog"], dialog[open], [role="menu"], [role="listbox"]')]
      .filter(node => node !== dialog && !dialog.contains(node) && !node.matches('[data-agents-dock]') && drawn(node, true))
    if (dialogs.length > 0) return null
    return { form, dialog }
  }

  const deadline = Date.now() + 2500
  const before = observe()
  if (!before.visible || before.surface || before.screen === 'connect' || before.screen === 'unavailable') return false

  if (action.op === 'open') {
    if (useNewHobkin.getState().open || before.overlay || before.overlayStack?.length) return false
    useNewHobkin.getState().openSheet()
    while (Date.now() < deadline) {
      if (!current()) return false
      const now = observe()
      const mounted = soleFormDialog()
      if (now.visible && !now.surface && now.overlay === 'dialog' && now.overlayStack?.length === 1 && now.overlayStack[0] === 'dialog' && useNewHobkin.getState().open && mounted) {
        const focusable = mounted.form.querySelector<HTMLElement>('input:not(:disabled), textarea:not(:disabled)') ?? mounted.form
        if (drawn(focusable) && reachable(focusable)) {
          focusable.focus({ preventScroll: true })
          return { status: 'open' }
        }
      }
      await wait()
    }
    return false
  }

  // Cancel: require NewHobkin to be the sole active dialog before closing.
  if (!useNewHobkin.getState().open || before.overlay !== 'dialog' || before.overlayStack?.length !== 1 || !soleFormDialog()) return false
  useNewHobkin.getState().closeSheet()
  while (Date.now() < deadline) {
    if (!current()) return false
    const now = observe()
    if (now.visible && !now.surface && !now.overlay && !now.overlayStack?.length && !useNewHobkin.getState().open && !soleFormDialog()) {
      return { status: 'cancelled' }
    }
    await wait()
  }
  return false
}
