import { useEffect, type RefObject } from 'react'
import { create } from 'zustand'

/** A list that hangs under an agent's header: its tasks or its schedules. Its agents are under its input. */
export type DropName = 'tasks' | 'schedules'

/**
 * Which list hangs open under the header. One at a time, so neither covers the other. Kept while the window is open,
 * the same for every agent, as Control+O keeps its blocks.
 */
export const useDrop = create<{ open: DropName | null; setOpen: (name: DropName, open: boolean) => void }>((set) => ({
  open: null,
  setOpen: (name, open) => set((state) => ({ open: open ? name : state.open === name ? null : state.open })),
}))

interface OpenDrop {
  name: DropName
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
 * Closes an open drop on a pointer press outside every mounted root of that drop.
 * Several agents can mount the same drop at once (in a grid, or a kept/leaving page), so one
 * capture listener per document checks every open root for the active drop before closing it.
 */
function handleOutsidePointerDown(entries: Set<OpenDrop>, event: PointerEvent): void {
  const open = useDrop.getState().open
  if (open === null) return
  if (isNode(event.target)) {
    for (const entry of entries) {
      if (entry.name === open && entry.root.current?.contains(event.target)) return
    }
  }
  useDrop.getState().setOpen(open, false)
}

/**
 * Registers an open header drop so a press anywhere outside it closes the list, as a popover does.
 * Focus stays with whatever was pressed instead of being pulled back to the pill.
 */
export function useDropOutside(name: DropName, open: boolean, root: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    if (!open) return
    const doc = root.current?.ownerDocument ?? (typeof document !== 'undefined' ? document : null)
    if (!doc) return
    const entry: OpenDrop = { name, root }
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
  }, [name, open, root])
}
