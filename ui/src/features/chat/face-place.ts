import { PET_FOOT_Y } from '@/avatar/pets.ts'

/**
 * Where hobkin's face stands beside the input. Its art is drawn in a box wider and taller than the pet, so the box's
 * empty edges hang past the face's place: its body on the conversation's left edge, its feet on the input's bottom line.
 * The agents' faces stand under it in the same column (`AgentsDock.tsx`).
 */

/** The side of the face's box. */
export const FACE_SIZE = 104

/** The pet's feet end at y 197.5 of a view box that ends at 228, so that much of the box hangs under the input's bottom line. */
const BASE_INSET = ((228 - PET_FOOT_Y) / 256) * FACE_SIZE

/** The pet's body is 34 to 166 across, in a view box from -28 to 228, so that much of the box is empty at each side. */
const SIDE_INSET = ((34 + 28) / 256) * FACE_SIZE

/** The room kept between the body and the input: enough for a waving hand. */
const BESIDE = 14

/** The face's column, from the conversation's left edge to the input's: the body and the room beside it. */
export const FACE_COLUMN = FACE_SIZE - 2 * SIDE_INSET + BESIDE

/** How far the box's empty edges hang past the face's place. */
export const FACE_OVERHANG = {
  marginBottom: -BASE_INSET,
  marginLeft: -SIDE_INSET,
  marginRight: BESIDE - SIDE_INSET,
} as const
