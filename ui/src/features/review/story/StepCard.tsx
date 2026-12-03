import type { Unit } from '#shared/review/assessment.ts'
import type { ReviewNode, StoryStep } from '#shared/review/types.ts'
import { Kbd } from '@/components/ui/kbd.tsx'
import { unseenNeeds } from '../panel/evidence.ts'
import { useSession } from '../state/context.tsx'
import { closingBrief, openingBrief } from './brief.ts'
import { Catch, Eyebrow, Sure } from './StepBody.tsx'

/** A step of the story, as it is told. */
export interface StepContent {
  kind: 'step'
  key: string
  step: StoryStep
  index: number
  total: number
}

/**
 * What is told on the canvas: a step of the story, or a node the reviewer stepped aside to, with the step to go back to
 * (null in Free Roam, where no step leads).
 */
export type CardContent = StepContent | { kind: 'node'; key: string; node: ReviewNode; backTo: number | null }

/** A test of the review, not a helper the tests use. */
const isTest = (node: ReviewNode) => node.kind === 'test' && !node.supports?.length

/**
 * The card of the opening and of the closing, told the BRIEF way (`brief.ts`) in the same places as every step's card.
 * The opening tells the whole change: the call, what it does in one sentence, the one catch that matters most and how
 * its tests went, with none of the scanner's notices, no count of files and lines and no title again (the user,
 * 2026-12-03). The closing says what is left before the review is submitted, each with the key that does it, and
 * Submit. Its type is 14 pixels and up, as the step's card's is.
 */
export function CardBody({ content, units }: { content: StepContent; units?: readonly Unit[] | undefined }) {
  const { step, index, total } = content
  const review = useSession((session) => session.review)
  const notes = useSession((session) => session.notes)
  const unseen = useSession((session) => unseenNeeds(session.review.nodes, session.seen))
  const parts =
    step.kind === 'closing'
      ? closingBrief({ index, total, notes, unseen })
      : openingBrief({ step, index, total, units, notices: review.notices, tests: review.nodes.filter(isTest) })

  return (
    <div className="rv-step-body">
      {parts.map((part) => {
        switch (part.part) {
          case 'eyebrow':
            return <Eyebrow key="eyebrow" part={part} />
          case 'claim':
            return (
              <h3 key="claim" className="rv-step-claim">
                {part.text}
              </h3>
            )
          case 'why':
            return (
              <p key="why" className="rv-step-text">
                {part.text}
              </p>
            )
          case 'catch':
            return <Catch key="catch" part={part} />
          case 'sure':
            return <Sure key="sure" part={part} />
          case 'todo':
            return (
              <ul key="todo" className="rv-step-left" aria-label="What is left">
                {part.items.map((item) => (
                  <li key={item.text}>
                    <span>{item.text}</span>
                    {item.keys ? <Kbd>{item.keys}</Kbd> : null}
                  </li>
                ))}
              </ul>
            )
          default:
            return null
        }
      })}
    </div>
  )
}
