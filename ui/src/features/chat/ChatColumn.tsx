import { useMemo, useRef } from 'react'
import { sampleMessages } from '@/app/sample.ts'
import { useWelcome } from '../onboarding/welcome.ts'
import { useHasHost, useHost } from '@/lib/host/index.ts'
import type { ChatMessage } from '#shared/protocol/snapshot.ts'
import { ChatCommands } from '@/features/background-commands/CommandsLine.tsx'
import { ReportHighlight } from '@/features/reports/ReportHighlight.tsx'
import { ScheduleLine } from '@/features/schedules/ScheduleLine.tsx'
import { useScheduleRuns } from '@/features/schedules/use-schedule-runs.ts'
import { useChat } from './chat-store.ts'
import { Composer } from './Composer.tsx'
import { createConversationBuilder } from './conversation.ts'
import { MessageList } from './MessageList.tsx'
import { useToday } from './use-now.ts'
import { usePinnedScroll } from './use-pinned-scroll.ts'
import { usePresence } from './use-presence.ts'

const MINUTE_MS = 60000
const MAIN = { kind: 'main' } as const

// The frame's sample conversation, in the shape Hobkin's messages have, a minute apart and ending now.
const loadedAt = Date.now()
const SAMPLE: ChatMessage[] = sampleMessages.map((message, index) => ({
  id: `sample:${message.id}`,
  role: message.role === 'hobkin' ? 'assistant' : message.role,
  content: message.text,
  at: loadedAt - (sampleMessages.length - index) * MINUTE_MS,
  ...(message.tone ? { tone: message.tone } : {}),
}))

/**
 * The conversation column. The frame mounts this file and it fills the space it is given.
 * It shows Hobkin's stored conversation, the reply being written and what was just sent, and holds the input.
 * A browser tab with no host shows the frame's sample conversation, labelled as sample data. The Mac window never
 * does: until its host first answers it says it is connecting.
 */
export function ChatColumn() {
  const column = useRef<HTMLDivElement | null>(null)
  const scroll = usePinnedScroll()
  const hasHost = useHasHost()
  const connecting = useHost((state) => state.home === null)
  const welcome = useWelcome()
  const messages = useHost((state) => state.messages)
  const live = useHost((state) => state.live)
  const epoch = useHost((state) => state.epoch)
  const outbox = useChat((chat) => chat.outbox.entries)
  const local = useChat((chat) => chat.local)
  // Each run of the main chat's own schedules stands where it happened (056).
  const runs = useScheduleRuns(MAIN)
  usePresence(useChat((chat) => chat.draft.text.length > 0))
  // Only the day labels depend on the clock: the column draws again when the day turns, not each minute.
  const now = useToday()

  const buildConversation = useMemo(createConversationBuilder, [])
  const days = useMemo(
    () => (hasHost ? buildConversation({ messages, local, live, outbox, runs, now }) : buildConversation({ messages: SAMPLE, now })),
    [buildConversation, hasHost, messages, local, live, outbox, runs, now],
  )

  return (
    <div ref={column} className="flex h-full min-w-0 flex-col">
      <ScheduleLine place={MAIN} />
      <ChatCommands />
      <ReportHighlight />
      <div className="min-h-0 flex-1">
        <MessageList
          days={days}
          epoch={hasHost ? epoch : -1}
          scroll={scroll}
          empty={connecting ? 'Connecting to Hobkin…' : welcome
            ? 'Tell me what you want to do. We can work out the settings together.'
            : 'Nothing has been said yet. Write to Hobkin below.'}
          label={hasHost ? undefined : 'Sample data'}
        />
      </div>
      <Composer scroll={scroll} followWithin={column} />
    </div>
  )
}
