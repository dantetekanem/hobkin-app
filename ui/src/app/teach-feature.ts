import { suggestMessage } from '@/features/routines/ask.ts'
import type { ScreenDefinition } from './screens.ts'

/** Use the page, not its private contents, as context. Never turn a folder integration's label into instructions. */
export function teachFeature(page: Pick<ScreenDefinition, 'id' | 'label' | 'integration'>) {
  const feature = !page.integration ? page.label
    : page.id === 'conference-room' ? 'Conference Room'
    : page.id === 'github' ? 'GitHub'
    : /^[a-z0-9_-]{1,80}$/i.test(page.id) ? `the “${page.id}” integration page` : 'this integration'
  suggestMessage(`Teach me more about ${feature}. Use Hobkin’s guides, show me an example, and tell me if it’s experimental.`)
}
