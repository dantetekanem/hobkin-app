import type { BigIntStats } from 'node:fs'

export function resultStamp(stat: BigIntStats): string
export function proofResults(home: string): {
  read(id: string, stat: BigIntStats): unknown
  save(ids: ReadonlySet<string>): void
}
