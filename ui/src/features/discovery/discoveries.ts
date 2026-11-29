import { lessons } from './lessons.ts'

export const FIELD_GUIDE = Object.entries(lessons).map(([id, { text }]) => ({ id, text }))

const record = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null
const words = (value: unknown, limit: number): value is string => typeof value === 'string' && !!value.trim() && value.length <= limit

export function thoughtsOf(value: unknown) {
  const seen = new Set<string>()
  return (Array.isArray(value) ? value : []).flatMap(item => {
    if (!record(item) || !words(item.id, 120) || !words(item.text, 600) || seen.has(item.id)) return []
    seen.add(item.id)
    return [{ id: item.id, text: item.text, ...(item.source === 'dream' ? { source: 'dream' as const } : {}), ...(words(item.at, 40) ? { at: item.at } : {}) }]
  }).slice(0, 12)
}


