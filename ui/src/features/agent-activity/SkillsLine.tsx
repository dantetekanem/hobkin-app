import { memo } from 'react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip.tsx'
import './agent-activity.css'
import { glowIn } from './glow.ts'
// Keep the same yellow → orange → red scale legible on light and dark pills.
function countColor(count: number): string {
  const yellow = 'light-dark(#795d13, #fff1bc)'
  const orange = 'light-dark(#994400, #ffad59)'
  const red = 'light-dark(#ad2228, #ff646b)'
  return count <= 3
    ? `color-mix(in oklab, ${yellow}, ${orange} ${(count - 1) * 50}%)`
    : `color-mix(in oklab, ${orange}, ${red} ${Math.min(1, (count - 3) / 7) * 100}%)`
}

/**
 * The skills the agent loaded (skills.ts) in one line beside its tasks, "Using 3 skills" (_specs/070-load-skill). Hover
 * or keyboard focus lists their names in the order it loaded them, and nothing opens on a click. It is the tasks line's
 * pill with its still ring and never glows: a load is over at once. Its loads are not drawn as steps (steps.ts,
 * `tasksOnLine`): this is where they show. Nothing shows before the agent loads a skill.
 *
 * Mount it last in its row (`AgentLines.tsx`), so it only adds at the row's end and nothing beside it moves as it
 * appears or grows. With too little room it gives way first, and its words are cut. Given skills kept as they are until
 * the agent loads another, it draws again only then.
 */
export const Skills = memo(function Skills({ skills, hue }: { skills: readonly string[]; hue: number }) {
  if (skills.length === 0) return null
  return (
    <Tooltip>
      <TooltipTrigger
        // Hover and focus show the names. A click opens nothing, and does not hide them either.
        closeOnClick={false}
        render={<span data-agent-skills tabIndex={0} />}
        style={glowIn(hue)}
        className="aa-glow flex min-w-0 shrink-100 cursor-default items-center self-center rounded-full bg-surface-2 px-2.5 py-[3px] text-[12px] text-muted-foreground tabular-nums outline-none focus-visible:[box-shadow:0_0_0_2px_var(--hb-focus)]"
      >
        <span className="truncate">
          Using <span style={{ color: countColor(skills.length) }}>{skills.length}</span> {skills.length === 1 ? 'skill' : 'skills'}
        </span>
      </TooltipTrigger>
      <TooltipContent side="bottom" align="start" sideOffset={8} className="max-w-xs text-left leading-snug">
        <ol data-agent-skills-list aria-label="Loaded skills, in the order loaded" className="flex min-w-0 flex-col gap-0.5">
          {skills.map((name) => (
            <li key={name} className="break-words">
              {name}
            </li>
          ))}
        </ol>
      </TooltipContent>
    </Tooltip>
  )
})
