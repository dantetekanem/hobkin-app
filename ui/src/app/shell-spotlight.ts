/** Committed Spotlight model, scoped to its real field. No DOM values, arbitrary target callbacks or global keys. */
export type Destination = { screen: string; id?: string }
export interface SpotlightPort {
  text: string
  chosen?: string
  rows: { key: string; title: string; destination?: Destination; tip?: string }[]
  filter(text: string): void
  point(key: string): void
  close(): void
}
export const spotlightFields = new WeakMap<object, SpotlightPort>()
