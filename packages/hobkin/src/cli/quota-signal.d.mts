export interface QuotaSignal { resetAt: number | null }
export function quotaSignal(error: unknown, now?: number): QuotaSignal | null
