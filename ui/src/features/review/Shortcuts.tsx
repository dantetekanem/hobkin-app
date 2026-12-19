import { motion, useIsPresent } from 'motion/react'
import { useLayoutEffect, useRef } from 'react'
import type { GraphFlow } from '#shared/review/layout.ts'
import { Kbd } from '@/components/ui/kbd.tsx'
import { tween } from '@/lib/motion.ts'
import { ARROW, turnedArrow, type Direction } from './graph/navigate.ts'
import { useReduced, useSession } from './state/context.tsx'

/** Keys of the review that do one thing, and what they do. */
interface KeyGroup {
  title: string
  keys: [keys: string[], does: string][]
}

/** The keys of the review, grouped the way a reviewer uses them, with the arrows of a graph that reads `flow`. */
function groupsOf(flow: GraphFlow): KeyGroup[] {
  const arrow = (direction: Direction) => ARROW[turnedArrow(direction, flow)]
  const down = flow === 'top-to-bottom'
  return [
    {
      title: 'The steps through the graph',
      keys: [
        [[arrow('right'), 'space'], 'Next step'],
        [[arrow('left')], 'Previous step'],
        [['1 … 9', '0'], 'Step 1 to 10. Two digits make one number'],
        [['home', 'end'], 'First and last step'],
        [['B'], 'Back to the step'],
        [['G'], 'The whole graph'],
        [['P'], 'Story: from its first step, the steps leading'],
        [['O'], 'Free Roam: the whole graph, nothing leading. Every arrow moves between nodes'],
        [['I'], 'The code view: the change as a diff, file by file. Again to come back to the graph where it was'],
      ],
    },
    {
      title: 'The code view',
      keys: [
        [['↑', '↓'], 'In the files: the file above or below, its diff beside. In the diff: the changed line above or below'],
        [['↵', '→'], 'From the files to the diff. ← goes back'],
        [['⌥↑', '⌥↓'], 'Any line, the unchanged ones too'],
        [['⇧↑', '⇧↓'], 'Select lines for a note, on one side. With ⌥ through unchanged lines too'],
        [['J', 'K'], 'The next or previous group of changes'],
        [['home', 'end'], 'The first and last changed line'],
        [[']', '['], 'The next or previous file'],
        [['U', '⇧U'], 'The next or previous file not seen'],
        [['Z', 'R'], 'Mark the file seen, or take the mark off'],
        [['V', 'E', 'F'], 'One column or two, more lines around the changes, the whole file'],
        [['C', 'D'], 'A comment, or a question to discuss with the agent, on the selected lines, written under them. On lines with a note of that kind, open it'],
      ],
    },
    {
      title: 'The graph',
      keys: [
        [['/'], 'Find a node by name, path or kind'],
        [['L'], 'The outline, tucked at the left: every unit and file, the folded ones too. Type to filter, ↵ to go there, esc to tuck it'],
        [['U', '⇧U'], 'The next node that needs you and is not seen, or the one before'],
        [['J', 'K'], 'The next or previous zone, on its first part that needs you'],
        [['Z'], 'Mark what you are on as seen, or take the mark off. On a group, all it holds'],
        [['↵'], 'On a group of a large change: open it in place, or close it. On a folded zone: open it'],
        [[arrow('up'), arrow('down')], down ? 'The node to the left or right' : 'The node above or below'],
        [[`⇧${arrow('left')}`, `⇧${arrow('right')}`], down ? 'Along a wire up or down' : 'Along a wire to the left or right'],
        [['W'], 'Walk the wires of the focus'],
        [['Y', 'R'], 'Confirm or remove the open wire'],
        [[',', '.'], 'Back and forward through where you jumped'],
        [['↵'], 'Open the code of the focus, with what the change review says about it. Again to close it'],
      ],
    },
    {
      title: 'The code',
      keys: [
        [['V'], 'One column or two'],
        [['E'], 'More lines around the change'],
        [['F'], 'The whole file'],
        [['[', ']'], 'The file before or after, when the step has several'],
        [['⇧←', '⇧→'], 'The block of code before or after, and on into the next file'],
        [['+', '−'], 'A taller or shorter code panel'],
        [['⇧↑', '⇧↓'], 'Select lines for a note'],
        [['page up', 'page down'], 'Scroll the code'],
      ],
    },
    {
      title: 'Notes and the agent',
      keys: [
        [['N', 'C'], 'A comment on what you are on, in the input at the bottom'],
        [['D'], 'A question to discuss with the agent about what you are on. It waits until you discuss it'],
        [['H'], "Ask the review's agent about what you are on, at once. It answers beside the review"],
        [['⌘', 'D'], "The review's agent beside the review, with the questions that wait, the keyboard in its talk box. Again, or esc there, to come back"],
        [['↵'], 'In the input: keep the comment or the question to discuss, or send the question to the agent. ⇧↵ starts a new line'],
        [['esc'], 'In the input: back to the review, the words kept. It never stops Hobkin'],
        [['\\'], 'Hide the panel, or bring it back'],
        [['{', '}'], 'In a stack: the review of the layer under this one, or of the layer over it'],
        [['⇧S'], 'On a change above 300 lines, put the keyboard on Make it a stack, beside Refresh review. Enter starts the agent'],
      ],
    },
    {
      title: 'The proof beside the review',
      keys: [
        [['T'], 'Open the proof on the first model that needs a look. Again, or esc, to close it'],
        [['⇧T'], 'Open the proof on its full page. Back comes back here as it was'],
        [['J', 'K'], 'The next and previous model of the change'],
        [['F', '⇧F'], 'The next and previous thing that failed'],
        [['1', '2', '3'], 'Run, State graph, Math'],
        [['/'], 'Search the state graph'],
        [['R'], 'Run the check again, once it ended'],
        [['↑', '↓'], 'The parts of the proof'],
      ],
    },
    {
      title: 'Review actions',
      keys: [
        [['S'], 'Open review actions. A key or a click shows what it does, and the same key, ↵ or a second click within ten seconds does it. esc closes it with nothing done'],
        [['A', 'M'], 'Open Approve or Approve and merge, showing what it does and how many parts that need you are not seen'],
        [['R', 'P'], 'In review actions: Request changes, and on a pull request Publish comments'],
        [['D'], 'In review actions: discuss the questions that wait with the agent'],
      ],
    },
    {
      title: 'Leaving',
      keys: [
        [['esc'], 'One level back: the note being written, the finder, the proof, a wire, selected lines, the code, every open group at once, then the review'],
        [['⌘', '/'], 'These shortcuts'],
      ],
    },
  ]
}

/**
 * Every key of the review, on ⌘/. It sits over the graph and goes with Escape, ⌘/ again, or a click outside it,
 * and gives the keyboard back to the review.
 */
export function Shortcuts({ onClose }: { onClose: () => void }) {
  const flow = useSession((session) => session.view.flow)
  const sheet = useRef<HTMLDivElement>(null)
  const present = useIsPresent()
  const reduced = useReduced()
  useLayoutEffect(() => {
    if (present) sheet.current?.focus({ preventScroll: true })
  }, [present])
  const rest = 'translateY(0px) scale(1)'
  const tucked = 'translateY(6px) scale(0.98)'
  return (
    <motion.div className="absolute inset-0 z-40 grid place-items-center p-6"
      inert={!present} aria-hidden={!present}
      initial={reduced ? false : { opacity: 0.7 }}
      animate={{ opacity: 1, transition: tween.enter }}
      exit={{ opacity: 0, transition: reduced ? { duration: 0 } : tween.exit }}>
      <button type="button" tabIndex={-1} aria-label="Close the shortcuts" className="absolute inset-0 cursor-default bg-background/40" onClick={onClose} />
      <motion.div
        ref={sheet}
        initial={reduced ? false : { transform: tucked }}
        animate={{ transform: rest, transition: tween.enter }}
        exit={reduced ? undefined : { transform: tucked, transition: tween.exit }}
        role={present ? 'dialog' : undefined}
        aria-label="Review shortcuts"
        aria-modal={present || undefined}
        data-ui-drive-overlay={present ? 'shortcuts' : undefined}
        tabIndex={-1}
        onKeyDown={(event) => {
          event.stopPropagation()
          if(event.key==='Tab')event.preventDefault()
          if (event.key === 'Escape' || (event.metaKey && (event.key === '?' || event.key === '/'))) {
            event.preventDefault()
            onClose()
          }
        }}
        className="rv-float rv-scroll relative grid max-h-full w-full max-w-[720px] grid-cols-1 gap-x-8 gap-y-5 overflow-y-auto rounded-2xl p-5 outline-none sm:grid-cols-2"
      >
        {groupsOf(flow).map((group) => (
          <section key={group.title} className="flex flex-col gap-2">
            <h2 className="eyebrow">{group.title}</h2>
            <dl className="grid grid-cols-[auto_1fr] items-baseline gap-x-3 gap-y-1.5 text-[12.5px]">
              {group.keys.map(([keys, does]) => (
                <div key={does} className="contents">
                  <dt className="flex gap-1 whitespace-nowrap">
                    {keys.map((key) => (
                      <Kbd key={key}>{key}</Kbd>
                    ))}
                  </dt>
                  <dd>{does}</dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </motion.div>
    </motion.div>
  )
}
