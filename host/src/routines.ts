import { randomUUID } from 'node:crypto'
import { readCheckDetail, scheduleDefinition } from 'hobkin/src/cli/checks.mjs'
import type { CommandArgs } from '#shared/commands/registry.ts'
import type { RoutineDetailWire } from '#shared/protocol/routines.ts'
import type { HostHandlers } from './commands.ts'

/**
 * A routine's switch, its times and Run now, each through hobkin's own runner: `change` writes the routine's file the
 * way hobkin checks every routine file (`changeSchedule` in its `src/cli/schedules.mjs`), and `trigger` runs it once,
 * as the main agent's run_routine does. Each answers once hobkin's snapshot has the change, and a refusal comes back
 * in hobkin's words. Spec: 010-routines.
 */

type RoutineChange =
  | Omit<CommandArgs<'routine.events'>, 'id'>
  | { delete: string }
  | { enabled: boolean; expectedDefinition?: string }
  | { category: string | null }
  | Pick<CommandArgs<'routine.times'>, 'at' | 'window' | 'expectedDefinition'>

/** What the host needs of hobkin's application for its routines. */
export interface RoutinesApp {
  runner: object
  runtime?: { directory: string; document?: () => Promise<unknown> }
  snapshot?: { schedules?: unknown[]; reports?: unknown[] }
  refresh(): Promise<unknown>
}

/** hobkin's runner, as far as routines call it. `hobkin-work.d.ts` types it only as far as Work calls it. */
interface RoutineRunner {
  trigger(scheduleId: string, requestId: string): Promise<{ id: string; status?: string; replay?: boolean }>
  answerRoutineAlert(answer: Omit<CommandArgs<'routine.alertAnswer'>, 'home'>): Promise<void>
  change(scheduleId: string, change: RoutineChange, observedSwitchDefinition?: string): Promise<unknown>
}
const runnerOf = (hobkin: RoutinesApp) => hobkin.runner as RoutineRunner

export function routineHandlers({ app, home }: { app: () => RoutinesApp; home: () => string }): Pick<HostHandlers, 'routine.run' | 'routine.enable' | 'routine.times' | 'routine.events' | 'routine.delete' | 'routine.alertAnswer' | 'routine.detail' | 'routine.category'> {
  const change = async (id: string, to: RoutineChange) => {
    const hobkin = app()
    await runnerOf(hobkin).change(id, to)
    await hobkin.refresh()
    return { ok: true } as const
  }

  return {
    'routine.run': async ({ id }) => {
      const hobkin = app()
      // Each press is a request of its own. hobkin refuses another while the routine runs.
      const started = await runnerOf(hobkin).trigger(id, `client:${randomUUID()}`)
      await hobkin.refresh()
      // Evidence for the same native response only. The exact admitted ID, not latest/by-routine,
      // identifies the runtime record and its definition. Older runtimes may not supply this proof.
      try {
        if (started.status==='running' && !started.replay && /^once:[a-f0-9]{64}$/.test(started.id) && hobkin.runtime?.document) {
          const document=await hobkin.runtime.document() as {runs?:Record<string,{id?:unknown;kind?:unknown;trigger?:unknown;scheduleId?:unknown;definition?:unknown}>}|null
          const row=document?.runs?.[started.id]
          if (row?.id===started.id && row.kind==='background' && row.trigger==='manual' && row.scheduleId===id && typeof row.definition==='string' && /^[a-f0-9]{64}$/.test(row.definition)) {
            return {run:started.id,definition:row.definition,admission:'running'} as const
          }
        }
      } catch { /* The existing native run result remains available without exact-version proof. */ }
      return { run: started.id }
    },
    'routine.alertAnswer': async ({ home: expectedHome, ...answer }) => {
      if (expectedHome !== home()) throw Error('This routine alert is from a different home.')
      const hobkin = app()
      await runnerOf(hobkin).answerRoutineAlert(answer)
      await hobkin.refresh()
      return { ok: true }
    },
    'routine.delete': async ({ id, expectedDefinition }) => {
      const hobkin = app()
      const receipt = await runnerOf(hobkin).change(id, { delete: expectedDefinition }) as { id?: string; deleted?: boolean } | null
      if (receipt?.id !== id || receipt.deleted !== true) throw Error('hobkin did not confirm deletion of this routine.')
      await hobkin.refresh()
      return { id, deleted: true }
    },
    'routine.enable': async ({ id, enabled }) => {
      const hobkin = app()
      let before: Record<string, unknown> | undefined
      const schedules = hobkin.snapshot?.schedules
      if (schedules) {
        for (const row of schedules) {
          if ((row as { id?: unknown } | null)?.id !== id) continue
          if (before !== undefined) { before = undefined; break }
          before = row as Record<string, unknown>
        }
      }
      const expectedDefinition = before ? scheduleDefinition(before) : undefined
      if (!expectedDefinition || !/^[a-f0-9]{64}$/.test(expectedDefinition) || before?.enabled === enabled) return change(id, { enabled })
      const result = await runnerOf(hobkin).change(id, { enabled }, expectedDefinition) as {id?:unknown;enabled?:unknown;previousEnabled?:unknown;previousDefinition?:unknown;definition?:unknown}|null
      await hobkin.refresh()
      if (result?.id === id && result.enabled === enabled && result.previousEnabled === !enabled && result.previousDefinition === expectedDefinition && typeof result.definition === 'string' && /^[a-f0-9]{64}$/.test(result.definition) && result.definition !== expectedDefinition) {
        return {ok:true, previousDefinition:expectedDefinition, definition:result.definition, enabled} as const
      }
      return {ok:true} as const
    },
    'routine.events': ({ id, ...edit }) => change(id, edit),
    'routine.times': ({ id, at, window, expectedDefinition }) => change(id, { ...(window ? { window } : { at }), ...(expectedDefinition === undefined ? {} : { expectedDefinition }) }),
    'routine.category': ({ id, category }) => change(id, { category }),
    'routine.detail': ({ id }): RoutineDetailWire => {
      const hobkin = app()
      const root = hobkin.runtime?.directory ?? home()
      const schedules = Array.isArray(hobkin.snapshot?.schedules) ? hobkin.snapshot!.schedules : []
      const schedule = schedules.find((row): row is Record<string, unknown> => row !== null && typeof row === 'object' && (row as { id?: unknown }).id === id)
      const detail = readCheckDetail(root, schedule ?? id)
      type DetailReport = { id: string; title: string; at?: string; body: string; short?: string; outcome: string; scheduleId?: string }
      let latest: DetailReport | undefined
      let reportCount = 0
      const reports = hobkin.snapshot?.reports
      if (Array.isArray(reports)) {
        for (const row of reports) {
          if (row !== null && typeof row === 'object' && (row as { scheduleId?: unknown }).scheduleId === id) {
            if (!latest) latest = row as DetailReport
            reportCount++
          }
        }
      }
      return {
        id: detail.id,
        log: detail.log,
        memory: detail.memory,
        memoryTruncated: detail.memoryTruncated,
        policy: detail.policy,
        dream: detail.dream,
        warm: detail.warm,
        hot: detail.hot,
        latestReport: latest ? {
          id: latest.id,
          title: latest.title,
          ...(latest.at ? { at: latest.at } : {}),
          body: latest.body,
          ...(latest.short ? { short: latest.short } : {}),
          outcome: latest.outcome,
        } : null,
        reportCount,
      }
    },
  }
}
