import { hobkinAgentId } from '#shared/protocol/hobkins.ts'
import { parsePetDesign, petKey, type PetDesign } from '../avatar/custom-pet.ts'
import { BODY_PATH, FEET, isPet, MARK_BOX, PET_PARTS, type PetChoice } from '../avatar/pets.ts'
import { hueOf } from '../lib/host/frame.ts'

const durable = (id: unknown): id is string => typeof id === 'string' && /^[a-f0-9]{8}$/.test(id)

/** The frame may request navigation, never a turn or arbitrary command. The host checks foreground activation. */
export function durableTarget(event: Pick<MessageEvent, 'source' | 'data'>, own: MessageEventSource, active: boolean, rows: readonly {id:string}[]) {
  if (!active || event.source !== own || event.data?.type !== 'hobkin:open-durable') return null
  const { id } = event.data
  return durable(id) && rows.some(row => row.id === id) ? hobkinAgentId(id) : null
}

/** Only the active character's painted shape leaves the window, never its name, settings or the pet library. */
export function markFor(id: string, choice: PetChoice, designs: readonly PetDesign[]): string | undefined {
  if (!durable(id) || choice === 'none') return
  const design = parsePetDesign(designs.find(d => petKey(d) === choice))
  const parts = design ? [design.left, design.right].map(d => `<path d="${d}"/>`) :
    PET_PARTS[isPet(choice) ? choice : 'ears'].map(p => `<path d="${p.d}" ${p.paint === 'stroke' ? `fill="none" stroke="currentColor" stroke-width="${p.strokeWidth}" stroke-linecap="round"` : p.paint === 'eye' ? 'fill="white"' : ''}/>`)
  const {x, y, size} = MARK_BOX
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${x} ${y} ${size} ${size}" color="oklch(0.62 0.11 ${hueOf(id)})" fill="currentColor">${parts.join('')}${FEET.map(f => `<ellipse cx="${f.cx}" cy="${f.cy}" rx="${f.rx}" ry="${f.ry}"/>`).join('')}<path d="${design?.body ?? BODY_PATH}"/><circle cx="84" cy="138" r="10" fill="white"/><circle cx="116" cy="138" r="10" fill="white"/></svg>`
  return `data:image/svg+xml,${encodeURIComponent(svg)}`
}
