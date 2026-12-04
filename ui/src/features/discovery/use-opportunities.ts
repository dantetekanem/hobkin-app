import { useMemo } from 'react'
import type { JobActivity } from '#shared/protocol/activity.ts'
import { useView } from '@/app/view-store.ts'
import { isLive, useHost } from '@/lib/host/index.ts'
import { answersOf } from '../actions/items.ts'
import { useActionItems } from '../actions/store.ts'
import { skillOf } from '../agent-activity/skills.ts'
import { kindOf } from '../reports/report.ts'
import { useReports } from '../reports/store.ts'
import { useLocalOccasions } from './local-occasions.ts'
import { observeTips, type Opportunity } from './observe.ts'

const NONE: Opportunity[] = []

export function useOpportunities(home: string | null): Opportunity[] {
  const ready = useHost(s => Boolean(home && home === s.home && s.snapshotReady && isLive(s)))
  const screen = useView(s => s.screen)
  const project = useView(s => s.project)
  const work = useHost(s => s.work)
  const canvas = useHost(s => s.canvas)
  const widgets = useHost(s => s.widgets)
  const models = useHost(s => Boolean(s.models))
  const memoryStamp = useHost(s => s.snapshot.memoriesStamp)
  const runs = useHost(s => s.snapshot.runs)
  const hobkins = useHost(s => s.snapshot.hobkins)
  const teams = useHost(s => s.snapshot.teamsAgents)
  const skills = useHost(s => {
    const activity = s.snapshot.jobActivity as JobActivity | undefined
    const run = s.snapshot.runs?.find(r => r.work?.item && r.id && activity?.[r.id]?.some(entry => skillOf(entry)))
    return run?.id
  })
  const agentWake = useHost(s => s.snapshot.agentSchedules?.find(a => a.state === 'waiting' && (a.owner?.kind === 'hobkin' || a.owner?.kind === 'main'))?.id)
  const proof = useHost(s => s.proofs?.runs.find(r => r.outcome === 'broken')?.id)
  const inbox = useReports(s => s.sample ? null : s.inbox)
  const rows = useActionItems(s => s.sample ? undefined : s.rows)
  const local = useLocalOccasions()
  return useMemo(() => {
    if (!ready) return NONE
    const reports = inbox?.reports.filter(r => kindOf(r) === 'done')
    const decisions = rows?.filter(r => r.answers?.by === 'decision' && ['merge', 'work', 'yours', 'pickup'].includes(r.kind))
    const helper = runs?.find(r => r.work?.item && r.id && teams?.[r.id]?.some(a => a.state === 'running'))
    return observeTips({ screen, shortcuts: true, project, projects: work?.projects, runs, changes: work?.finished.flatMap(g => g.changes),
      codeProjects: work?.projects.filter(p => p.kind !== 'goal').map(p => p.slug), canvas, memoryStamp,
      board: Boolean(widgets), widget: widgets?.widgets.find(w => w.kind === 'command')?.id, models,
      researcher: hobkins?.find(h => h.mode === 'autoresearch')?.id, helper: helper?.id, schedule: agentWake, skillRun: skills, proof,
      report: reports?.[0]?.id, catchUp: reports?.find(r => !inbox?.read.has(r.id))?.id,
      decision: decisions?.[0]?.id, typedAnswer: decisions?.find(r => answersOf(r, false).words)?.id,
      reports: inbox?.reports, local: Object.values(local).filter(o => o.home === home),
    })
  }, [ready, home, screen, project, work, runs, teams, canvas, widgets, models, memoryStamp, hobkins, skills, agentWake, proof, inbox, rows, local])
}
