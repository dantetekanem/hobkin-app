import type { ModelsState } from '#shared/protocol/models.ts'
export function validModelControlRequest(value: unknown): boolean
export function catalogView(value: ModelsState | null, search?: string): { availability: string; models: { id: string; name: string; efforts: string[] }[] }
