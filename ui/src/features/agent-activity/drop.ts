import { useEffect, type RefObject } from 'react'
import { create } from 'zustand'

/** A list that hangs under an agent's header: its tasks, its schedules or its background commands. Its agents are under its input. */
export type DropName = 'tasks' | 'schedules' | 'commands'

/** The owner of the lists the main chat opens. Hobkin's mind shows the same agent on its own page, and opens its own. */
export const CHAT_DROPS = 'chat'

export interface DropState {
  open: DropName | null
  /** Which pane or agent owns the open drop, so agents sharing a grid open their own lists independently. */
  owner: string | null
  setOpen: (name: DropName, open: boolean, owner?: string) => void
}

/** True when `state` has `name` open for `owner`. */
export const isDropOpen = (state: Pick<DropState, 'open' | 'owner'>, name: DropName, owner: string): boolean =>
  state.open === name && state.owner === owner

/**
 * Which list hangs open under a pane's header, and which agent owns it. One at a time, so neither covers another and
 * opening a list in one grid pane never opens another pane's list.
 */
export const useDrop = create<DropState>((set) => ({
  open: null,
  owner: null,
  setOpen: (name, open, owner = '') =>
    set((state) => {
      if (open) return { open: name, owner }
      if (state.open === name && (owner === '' || state.owner === owner)) return { open: null, owner: null }
      return state
    }),
}))

interface OpenDrop {
  name: DropName
  owner: string
  root: RefObject<HTMLElement | null>
}

interface DocDrops {
  entries: Set<OpenDrop>
  onDown: (event: PointerEvent) => void
}

const openByDoc = new Map<Document, DocDrops>()

function isNode(value: EventTarget | null): value is Node {
  return value !== null && typeof (value as { nodeType?: unknown }).nodeType === 'number'
}

/**
 * Closes an open drop on a pointer press outside the open drop's mounted root.
 * One capture listener per document checks only entries matching both the active drop name and owner.
 */
function handleOutsidePointerDown(entries: Set<OpenDrop>, event: PointerEvent): void {
  const { open, owner } = useDrop.getState()
  if (open === null || owner === null) return
  if (isNode(event.target)) {
    for (const entry of entries) {
      if (entry.name === open && entry.owner === owner && entry.root.current?.contains(event.target)) return
    }
  }
  useDrop.getState().setOpen(open, false, owner)
}

/**
 * Registers an open header drop so a press anywhere outside it closes the list, as a popover does.
 * Focus stays with whatever was pressed instead of being pulled back to the pill.
 */
export function useDropOutside(name: DropName, owner: string, open: boolean, root: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    if (!open) return
    const doc = root.current?.ownerDocument ?? (typeof document !== 'undefined' ? document : null)
    if (!doc) return
    const entry: OpenDrop = { name, owner, root }
    let bucket = openByDoc.get(doc)
    if (!bucket) {
      const entries = new Set<OpenDrop>()
      const onDown = (event: PointerEvent) => handleOutsidePointerDown(entries, event)
      bucket = { entries, onDown }
      openByDoc.set(doc, bucket)
      doc.addEventListener('pointerdown', onDown, true)
    }
    bucket.entries.add(entry)
    return () => {
      bucket.entries.delete(entry)
      if (bucket.entries.size === 0) {
        openByDoc.delete(doc)
        doc.removeEventListener('pointerdown', bucket.onDown, true)
      }
    }
  }, [name, owner, open, root])
}
