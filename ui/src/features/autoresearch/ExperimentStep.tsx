import { FlaskConical } from 'lucide-react'
import { experimentRow } from '#shared/autoresearch/rows.ts'
import { span } from '#shared/autoresearch/format.ts'
import { useBlock } from '@/features/agent-activity/blocks.ts'
import { FoldRow, StateMark } from '@/features/agent-activity/StepView.tsx'
import type { Step } from '@/features/agent-activity/steps.ts'
import { LineText } from './Spans.tsx'

/**
 * One of pi-autoresearch's calls as it draws them in Pi's terminal (_specs/080-autoresearch, `rows.ts`): the call on its
 * row, and under it what the result says, in pi-autoresearch's colors. The row opens as Pi's expanded tool output does,
 * by a click or with every other block by Control+O, to more of what the run printed. A call that failed says why in red.
 */
export function ExperimentStep({ step }: { step: Extract<Step, { kind: 'experiment' }> }) {
  const block = useBlock('other', step.key)
  const row = experimentRow(step.name, step.args, step.facts, { output: step.output, running: step.state === 'running', opened: block.open })
  const failed = step.state === 'failed' && !step.facts
  const lines = failed ? row.lines.map((line) => line.map(({ text }) => span('error', text))) : row.lines
  const toggles = row.opens || block.open
  return (
    <div className="flex flex-col gap-0.5">
      <FoldRow icon={FlaskConical} open={block.open} onToggle={toggles ? block.toggle : undefined} failed={step.state === 'failed'}>
        <LineText line={row.call} className="truncate font-mono text-[12px]" />
        <span className="ml-auto">
          <StateMark state={step.state} />
        </span>
      </FoldRow>
      {lines.length ? (
        <div className="pl-[22px] font-mono text-[12px] leading-[1.55] break-words whitespace-pre-wrap">
          {lines.map((line, index) => (
            <div key={index}>
              <LineText line={line} />
            </div>
          ))}
        </div>
      ) : null}
    </div>
  )
}
