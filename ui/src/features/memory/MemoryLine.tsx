import { useLayoutEffect, useRef } from 'react'
import { hostStore } from '@/lib/host/client.ts'
import { useHost } from '@/lib/host/hooks.ts'
import { currentMemoryLine, memoryLineOffers, type MemoryLineOffer } from './memory-line-offer.ts'
import type { MemoryNote } from '#shared/protocol/memory.ts'
import { lineWords } from './line.ts'
import { LinkPress } from './LinkPress.tsx'
import { memoryActions, memoryStore, openMemory, useMemory } from './use-memories.ts'

/**
 * See and Undo after the words of a chat line hobkin posts when an agent changes a memory (`057-shared-memory`). See
 * opens the Memory page on that memory. Undo is sent once and turns into what it did, in its own place on one line of
 * fixed height, so See never moves and the transcript does not shift.
 */
export function MemoryLine({ note, message }: { note: MemoryNote; message: string }) {
  const words = lineWords(useMemory((state) => state.lines[note.change]))
  const see = useRef<HTMLButtonElement>(null), undo = useRef<HTMLButtonElement>(null)
  const stamp = note.windowOffer
  const home = useHost(state => state.home), epoch = useHost(state => state.epoch)
  useLayoutEffect(() => {
    if (!stamp) return
    const owner = hostStore.getState(), offers: [HTMLElement, MemoryLineOffer][] = []
    const bind = (node: HTMLButtonElement | null, kind: MemoryLineOffer['kind']) => {
      if (!node) return
      const binding: MemoryLineOffer = { kind, message, change: note.change, stamp, current: () => {
        const now = hostStore.getState()
        return now.home === owner.home && now.epoch === owner.epoch && currentMemoryLine(binding, note.name) &&
          (kind !== 'memory-undo' || lineWords(memoryStore.getState().lines[note.change]) === null)
      } }
      memoryLineOffers.set(node, binding)
      offers.push([node, binding])
    }
    bind(see.current, 'memory-see')
    if (words === null) bind(undo.current, 'memory-undo')
    return () => { for (const [node, binding] of offers) if (memoryLineOffers.get(node) === binding) memoryLineOffers.delete(node) }
  }, [stamp, message, note.change, note.name, words, home, epoch])
  return (
    <span className="mt-1 flex h-6 min-w-0 items-center gap-3 text-[12.5px]">
      <LinkPress buttonRef={see} memoryOffer={Boolean(stamp)} onPress={() => openMemory(note.name)} label={`See the memory ${note.name} on the Memory page`}>
        See
      </LinkPress>
      {words === null ? (
        <LinkPress buttonRef={undo} memoryOffer={Boolean(stamp)} onPress={() => void memoryActions.undoLine(note.change)} label="Undo this change to a memory">
          Undo
        </LinkPress>
      ) : (
        <span role="status" title={words} className="min-w-0 truncate text-muted-foreground">
          {words}
        </span>
      )}
    </span>
  )
}
