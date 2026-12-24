import type { HobkinSender } from '../protocol/hobkins.ts'

/**
 * Who began a turn, when it was not the user: the main hobkin, or another durable hobkin by its name (`hobkin tell`).
 * Null for the user, which a turn read from before messages between hobkins means too.
 */
export function senderName(from: HobkinSender | undefined): string | null {
  if (!from || from.kind === 'user') return null
  if (from.kind === 'main') return 'the main hobkin'
  if (from.kind === 'dream') return 'dreaming'
  return from.title
}
