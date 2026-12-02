/** Agent-designed art is data only. The app owns the eyes, motion, layers and paint attributes. */
export interface PetDesign {
  id: string
  name: string
  color: string
  eyes: string
  body: string
  left: string
  right: string
}

const coordinates = { M: 2, L: 2, Q: 4, C: 6, Z: 0 } as const

/** Closed, absolute contours in the existing art square. No transforms, resources, markup or executable content. */
function contour(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 1600 || /[^MLQCZ\d.,\s-]/.test(value)) return false
  const tokens = value.replace(/([MLQCZ])/g, ' $1 ').trim().split(/[\s,]+/)
  if (tokens[0] !== 'M' || tokens.at(-1) !== 'Z' || !tokens.some(t => t === 'Q' || t === 'C' || t === 'L')) return false
  for (let i = 0; i < tokens.length;) {
    const op = tokens[i++]!
    if (!Object.hasOwn(coordinates, op)) return false
    for (let n = 0; n < coordinates[op as keyof typeof coordinates]; n++) {
      const t = tokens[i++] ?? ''
      if (!/^-?\d+(?:\.\d+)?$/.test(t) || Number(t) < -28 || Number(t) > 228) return false
    }
  }
  return true
}

export function parsePetDesign(value: unknown): PetDesign | null {
  if (!value || typeof value !== 'object') return null
  const { id, name, color, eyes, body, left, right } = value as Partial<PetDesign>
  if (typeof id !== 'string' || !/^[a-z][a-z0-9-]{0,39}$/.test(id) || typeof name !== 'string' || !name.trim() || name.length > 40) return null
  if (typeof color !== 'string' || !/^#[0-9a-f]{6}$/i.test(color) || typeof eyes !== 'string' || !/^#[0-9a-f]{6}$/i.test(eyes)) return null
  if (!contour(body) || !contour(left) || !contour(right)) return null
  return { id, name: name.trim(), color, eyes, body, left, right }
}

export function readPetReply(text: string): PetDesign | null {
  if (text.length > 8192) return null
  try { return parsePetDesign(JSON.parse(text)) }
  catch { return null }
}

export const petKey = (design: PetDesign): `custom:${string}` => `custom:${design.id}`
export const PET_LIMIT = 32

export function petLibrary(value: unknown): PetDesign[] {
  if (!Array.isArray(value)) return []
  const pets = new Map<string, PetDesign>()
  for (const entry of value.slice(0, PET_LIMIT)) {
    const design = parsePetDesign(entry)
    if (design) pets.set(design.id, design)
  }
  return [...pets.values()]
}
