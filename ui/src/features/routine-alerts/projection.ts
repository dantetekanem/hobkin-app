import { ROUTINE_ALERT_EXPIRY_MS, type RoutineAlert } from './controller.ts'
import type { RoutineAlertRow, RoutinePermission } from 'hobkin/src/cli/alerts-window-contract.mjs'

// An alert id names this window's connection and exact occurrence, not a routine or reusable notification key.
export const alertKey = (seat: string, parts: unknown[]) => `alert:${encodeURIComponent(JSON.stringify([seat, ...parts]))}`
export function routineAlertRow(seat: string, alert: RoutineAlert, preference: RoutinePermission, offered: 'banner'|'pending'|null, now: number): RoutineAlertRow {
  const expiresAt = alert.at + ROUTINE_ALERT_EXPIRY_MS
  const state = alert.at > now || now >= expiresAt ? 'expired' : preference.approvedAt === null || alert.at < preference.approvedAt ? 'unapproved' : offered ?? 'not-offered'
  return {
    id: alertKey(seat, ['routine', alert.routineId, alert.runId, alert.blockId, alert.driftId, alert.at, alert.kind ?? 'focus-check']),
    kind: alert.kind ?? 'focus-check', title: alert.title, body: alert.body, routineId: alert.routineId, runId: alert.runId, blockId: alert.blockId, driftId: alert.driftId, at: alert.at, expiresAt, state,
    responses: state === 'banner' || state === 'pending' ? alert.kind === 'routine' ? ['dismiss'] : ['still','end','snooze'] : [],
  }
}
