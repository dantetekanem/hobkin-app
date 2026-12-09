import { hobkinAgentId } from '#shared/protocol/hobkins.ts'
import { remembered } from '@/app/location.ts'
import { useView } from '@/app/view-store.ts'
import type { Destination } from './rules.ts'

/** Shared exact app routing for the native click and window-drive reveal; never emits an answer. */
export function reveal(opens: Destination): void {
  const view = useView.getState()
  switch (opens.to) {
    case 'question': return // The current sheet is above every screen.
    case 'actions': view.openScreen('actions'); return
    case 'item': view.openScreen('actions'); remembered.setState({ action: opens.id }); return
    case 'hobkin': view.openAgentCanvas(hobkinAgentId(opens.id)); return
    case 'review': view.openReviewFor(opens.id); return
    case 'chat': return // Chat is beside every screen.
  }
}
