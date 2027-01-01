import { Clock, Microscope, SquareTerminal } from 'lucide-react'
import { useMemo, type ReactNode } from 'react'
import { useHasLiveCommand } from '@/features/background-commands/use-commands.ts'
import { useWakeAt } from '@/features/chat/use-now.ts'
import { cn } from '@/lib/utils.ts'
import { faceRing, nextDueAt, placeOfAgent } from './schedules.ts'
import { useSchedules } from './use-schedules.ts'
import './schedule-ring.css'

/**
 * The ring around an agent's face in the agents list, lit in the sun while the agent keeps a live schedule
 * (`056-agent-schedules` A14), and breathing while one runs or is due (`faceRing`) or a background command runs.
 * `agentId` names the agent as the window does (`placeOfAgent`), a run's or a durable Hobkin's alike.
 *
 * It reads only its own schedules and whether a command is live, so a host message that leaves
 * them alone does not draw it again. The face it holds is drawn by the row, so a change here does not draw the face.
 */
export function ScheduleRing({ agentId, className, children, activeResearch }: { agentId: string; className?: string; children: ReactNode; activeResearch?: boolean }) {
  const place = useMemo(() => placeOfAgent(agentId), [agentId])
  const schedules = useSchedules(place)
  const command = useHasLiveCommand(place)
  const now = Date.now()
  const ring = faceRing(schedules, now)
  // It draws again when the soonest comes due, to breathe, and ticks for nothing else.
  useWakeAt(nextDueAt(schedules, now))
  const hasSchedule = ring === 'lit' || ring === 'breathes'
  const title = command ? (ring ? 'Has schedules and background commands' : 'Has background commands') : (ring ? 'Has schedules' : undefined)
  return (
    <span className={cn('schedule-ring', className)} data-schedules={command ? 'breathes' : ring ?? undefined} title={title}>
      {children}
      {activeResearch && (
        <Microscope aria-label="Active autoresearch" role="img" className={cn('pointer-events-none absolute -bottom-0.5 size-3 rounded-full bg-background text-foreground', hasSchedule ? '-left-0.5' : '-right-0.5')} />
      )}
      {command && (
        <SquareTerminal aria-label="Active background command" role="img" className="pointer-events-none absolute -top-0.5 -left-0.5 size-3 rounded-full bg-background text-foreground" />
      )}
      {hasSchedule && (
        <Clock aria-label="Active schedule" role="img" className="pointer-events-none absolute -right-0.5 -bottom-0.5 size-3 rounded-full bg-background text-foreground" />
      )}
    </span>
  )
}
