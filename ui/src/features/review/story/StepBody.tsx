import { useTipOccasion } from '@/features/discovery/local-occasions.ts'
import { ArrowLeft, ArrowRight, ArrowUpRight, Check, ChevronDown, ChevronRight, ChevronUp, CornerDownLeft, Info, LoaderCircle, Minus, TriangleAlert, X, type LucideIcon } from 'lucide-react'
import { Fragment, useMemo, useState, type ReactNode } from 'react'
import type { BlindCheck, Unit } from '#shared/review/assessment.ts'
import type { ReviewNode } from '#shared/review/types.ts'
import { Kbd } from '@/components/ui/kbd.tsx'
import { cn } from '@/lib/utils.ts'
import type { Tone } from '../../proofs/run/run-view.ts'
import { LevelBadge, statusOf } from '../graph/kinds.tsx'
import { isChangedCode, originWords, trailOf, type Trail } from '../graph/trail.ts'
import { openReviewActions } from '../keys.ts'
import { AskLink } from '../panel/AskLink.tsx'
import type { WalkLesson } from '../panel/defense.ts'
import { openEvidenceNode } from '../panel/open-evidence.ts'
import { InlineCode } from '../panel/InlineCode.tsx'
import { questionAsk } from '../panel/ask.ts'
import { pressRow, rowWords } from '../proof/beside.ts'
import { useReduced, useSession, useSessionStore } from '../state/context.tsx'
import { briefOf, type CatchPart, type EyebrowPart, type ReadMore, type SurePart, type TodoPart } from './brief.ts'
import type { ModelLine } from './node-models.ts'
import { firstTests, splitTests, TEST_HEADINGS, testsFor, type FocusTest, type TestsGraph } from './node-tests.ts'
import type { CardContent } from './StepCard.tsx'
import { useModelLines } from './use-model-checks.ts'

/**
 * What the card needs to know of the graph: the review's wires, what each test covers, the cards of folded tests, every
 * node, the review's own nodes in its order, for the way in, and the tests' paths, for the tests that reach it through
 * a caller.
 */
export interface CardGraph extends TestsGraph {
  covers: Readonly<Record<string, string>>
  nodes: readonly ReviewNode[]
}

export interface CardActions {
  openCode(): void
  back(): void
  /** Shows a test's code in the code panel, and leaves the focus where it is. */
  showTest(id: string): void
  /** Moves the focus to a node, opening its group when it is folded. B comes back. */
  goTo(id: string): void
}

interface BodyProps {
  content: CardContent
  historical?: boolean
  lesson?: WalkLesson | null
  /** The unit the step tells, or the node's, from the change review. */
  unit: Unit | undefined
  /** The change review's blind check, whose second reader can give the unit another level. Null when it did not run. */
  blind: BlindCheck | null
  /** What to say in place of a rating (`ratingGap`), or null when the change review has units. */
  gap: string | null
  graph: CardGraph
  /** Sends words to the review's agent. Null where hobkin is not connected, as in a sample review. */
  ask: ((text: string) => Promise<boolean>) | null
  actions: CardActions
  canOpenCode: boolean
  /** While the code panel is open it explains the unit beside its code, so the card keeps its eyebrow, its bottom line, its way in and how sure. */
  compact: boolean
  /** The node whose code the panel shows, or null when it is closed. */
  code: string | null
}

/** The most tests the card lists before the rest wait behind "Show N more". */
const TESTS_SHOWN = 4

/**
 * The card of a step, or of a node looked at off the story, told the BRIEF way (`brief.ts`; the user, 2026-12-03: "the
 * review box show a lot of non-needed information"): the same parts in the same places on every step, and a part with
 * nothing to say takes no room. Its place and level, the bottom line, where changed code is run from on one line, why in
 * two sentences, the catch, how sure on one line that shows the tests when pressed, the questions the review leaves with
 * a Discuss each, and Read more for the rest. Open code and the way back come last. Beside its level, the level the
 * blind check's second reader would give it instead, where it disagreed. Drawn twice: once unseen, to measure it.
 */
export function StepBody({ content, unit, blind, gap, graph, ask, actions, canOpenCode, compact, code, historical = false, lesson: reading }: BodyProps) {
  const lesson = !compact && content.kind === 'step' ? reading : null
  const focus = useMemo(() => (content.kind === 'step' ? content.step.focus : [content.node.id]), [content])
  const changed = focus.find((id) => isChangedCode(graph.nodeOf.get(id)))
  const trail = useMemo(() => (changed ? trailOf(graph, changed) : null), [changed, graph])
  const tests = useMemo(() => testsFor(focus, graph), [focus, graph])
  const models = useModelLines(focus)
  const parts = briefOf({ content, unit, blind, gap, tests, models, from: trail != null, graph, compact })
  useTipOccasion('origin', trail?.origin && changed)
  useTipOccasion('story', content.kind === 'step' && focus[0])

  const renderPart = (part: typeof parts[number]) => {
    switch (part.part) {
      case 'eyebrow':
        return <Eyebrow key="eyebrow" part={part} />
      case 'claim':
        return (
          <Fragment key="claim">
            <h3 className="rv-step-claim"><InlineCode text={part.text} /></h3>
            {lesson ? <Explanation lesson={lesson} historical={historical} actions={actions} /> : null}
          </Fragment>
        )
      case 'from':
        return trail ? <From key="from" trail={trail} nodeOf={graph.nodeOf} onGo={actions.goTo} /> : null
      case 'why':
        return <p key="why" className="rv-step-text"><InlineCode text={part.text} /></p>
      case 'catch':
        return <Catch key="catch" part={part} />
      case 'sure':
        return (
          <Sure key="sure" part={part}>
            <Tests tests={tests} models={models} code={code} onShow={actions.showTest} />
          </Sure>
        )
      case 'todo':
        return unit ? <Questions key="todo" part={part} unit={unit} ask={ask} /> : null
      case 'more':
        return <More key="more" more={part.more} expanded={!!lesson} />
    }
  }

  // Make the comparison the explanation, not a preamble to the same facts. Never
  // put a warning or a failed check behind the disclosure.
  const supplementary = (part: typeof parts[number]) => !!lesson && (
    part.part === 'from' || part.part === 'more' || part.part === 'todo' ||
    (part.part === 'why' && lesson.now.length > 0) ||
    (part.part === 'sure' && !!lesson.example && part.tone !== 'bad')
  )
  const rest = parts.filter(supplementary)
  return (
    <div className="rv-step-body">
      {historical ? <p className="text-warn-fg">Historical comparison · not evidence for the current revision</p> : null}
      {parts.filter(part => !supplementary(part)).map(renderPart)}
      {compact ? null : (
        <div className="rv-step-actions">
          {rest.length ? (
            <details className="rv-reader-extra">
              <summary>Review notes and checks</summary>
              <div className="rv-reader-notes">{rest.map(renderPart)}</div>
            </details>
          ) : null}
          {canOpenCode ? (
            <button type="button" className="rv-step-action" onClick={actions.openCode}>
              {code ? 'Close code' : 'Open code'}
              <Kbd>
                <CornerDownLeft />
              </Kbd>
            </button>
          ) : null}
          {content.kind === 'step' && content.backTo == null ? <GuideAction index={content.index} /> : null}
          {content.backTo != null ? (
            <button type="button" className="rv-step-action" onClick={actions.back}>
              <ArrowLeft aria-hidden="true" />
              Back to step {content.backTo + 1}
              <Kbd>B</Kbd>
            </button>
          ) : null}
        </div>
      )}
    </div>
  )
}

/** The last stop opens the same choices as S. It never restarts the guide or submits. */
function GuideAction({ index }: { index: number }) {
  const store = useSessionStore()
  const steps = useSession(session => session.walk.steps)
  const guided = useSession(session => session.mode === 'story' && session.look === 'graph')
  if (!guided || !index || steps[0]?.kind !== 'outcome') return null
  const next = steps[index + 1]
  return next ? (
    <button type="button" className="rv-reader-next" title={`Next: ${next.title}`} onClick={() => store.getState().walkTo(index + 1)}>
      Continue <ArrowRight aria-hidden size={16} />
    </button>
  ) : (
    <button type="button" className="rv-reader-next" onClick={event => openReviewActions(event.currentTarget)}>
      Review actions <Kbd>S</Kbd>
    </button>
  )
}

/** The comparison is a claim about source. A matching example is a separate claim
 * about a test, with its own result and a direct route to its code. */
function Explanation({ lesson, historical, actions }: { lesson: WalkLesson; historical: boolean; actions: CardActions }) {
  const store = useSessionStore()
  const editing = useSession(session => session.editor !== null)
  const { earlier, now, example, mapped } = lesson
  const contrast = now.find(row => row.contrast)
  const testContrast = mapped && !contrast ? example?.observations.find(row => row.contrast)?.contrast : undefined
  const explanation = contrast?.contrast ?? testContrast
  const visible = now.slice(0, 2)
  if (contrast && !visible.includes(contrast)) visible[1] = contrast
  const site = earlier?.node.subtitle?.split('/').slice(-2).join('/') || earlier?.node.title
  return (
    <div className="rv-reading" data-review-explanation>
      {earlier || visible.length ? (
        <div className="rv-reading-change">
          {earlier ? (
            <section>
              <h4>Before</h4>
              <p><InlineCode text={earlier.fact.plain ?? earlier.fact.text} /></p>
              <button type="button" className="rv-reading-location" disabled={editing} title="Open the previous rule in code" onClick={() => openEvidenceNode(store, earlier.node.id, 'source')}>
                {site}:{earlier.fact.line}
              </button>
            </section>
          ) : null}
          {visible.length ? (
            <section>
              <h4>Now</h4>
              <p><InlineCode text={visible.map(row => row.plain ?? row.text).join(' ')} /></p>
            </section>
          ) : null}
        </div>
      ) : null}
      {explanation ? (
        <div className="rv-reading-why">
          <h4>{testContrast ? 'What the test protects' : 'Why it matters'}</h4>
          <p><InlineCode text={explanation} /></p>
        </div>
      ) : null}
      {example ? (
        <section className="rv-reading-test">
          <div className="rv-reading-test-head">
            <h4>{mapped ? 'Test' : 'Related test · coverage unconfirmed'}</h4>
            {!historical && example.result ? (
              <span className={example.node.runnerError ? 'text-warn-fg' : example.node.status === 'failed' ? 'text-bad-fg' : 'text-muted-foreground'}>
                {example.result}
              </span>
            ) : null}
          </div>
          <button type="button" className="rv-reading-example" disabled={editing} onClick={() => actions.showTest(example.node.id)}>
            <span>{example.node.title}</span> <ArrowUpRight aria-hidden="true" size={16} />
          </button>
          {!testContrast && example.observations.length ? <p>Expected: <InlineCode text={example.observations.slice(-2).map(row => row.plain ?? row.text).join(' ')} /></p> : null}
        </section>
      ) : null}
    </div>
  )
}

/** The step's place, or the node's kind and state, with the part's level, and the second reader's where it disagreed. */
export function Eyebrow({ part }: { part: EyebrowPart }) {
  return (
    <div className="rv-step-eyebrow">
      <span>{part.text}</span>
      {part.level ? <LevelBadge level={part.level} critical={part.critical} mark={part.mark} /> : null}
      {part.second ? <span>Second reader: would give {part.second}</span> : null}
    </div>
  )
}

/** The catch: what could make it wrong, on two lines at most, the whole of it in its tooltip. */
export function Catch({ part }: { part: CatchPart }) {
  return (
    <p className="rv-step-catch" data-tone={part.tone} title={part.whole}>
      {part.tone === 'info' ? <Info aria-hidden="true" /> : <TriangleAlert aria-hidden="true" />}
      <span><InlineCode text={part.text} /></span>
    </p>
  )
}

const SURE_ICON: Readonly<Record<SurePart['tone'], LucideIcon>> = { ok: Check, bad: X, quiet: Minus }

/**
 * How sure: the proof and the tests on one line, the proof's evidence in its tooltip. With tests to show, a press shows
 * them under it, closed at first (the user, 2026-12-03: the tests folded behind that line).
 */
export function Sure({ part, children }: { part: SurePart; children?: ReactNode }) {
  const [open, setOpen] = useState(false)
  const Icon = SURE_ICON[part.tone]
  const line = (
    <>
      <Icon className="rv-tests-icon" data-tone={part.tone} aria-hidden="true" />
      <span className="rv-step-sure-text">{part.text}</span>
    </>
  )
  if (!part.list || !children) {
    return (
      <p className="rv-step-sure" title={part.whole}>
        {line}
      </p>
    )
  }
  return (
    <>
      <button type="button" className="rv-step-sure" aria-expanded={open} aria-label={`${part.text}. ${open ? 'Hide' : 'Show'} the tests`} title={part.whole} onClick={() => setOpen((shown) => !shown)}>
        {line}
        {open ? <ChevronUp aria-hidden="true" /> : <ChevronDown aria-hidden="true" />}
      </button>
      {open ? children : null}
    </>
  )
}

/** The questions the review leaves the reader, each with a Discuss that hands it to the review's agent. */
function Questions({ part, unit, ask }: { part: TodoPart; unit: Unit; ask: BodyProps['ask'] }) {
  return (
    <Section title="Questions for you">
      <ul className="rv-step-list">
        {part.items.map((item) => (
          // Keyed by its words, so another step's question never shows this one's "Sent".
          <li key={item.text} className="rv-step-question">
            <span>{item.text}</span>
            {item.discuss ? <AskLink words={questionAsk(unit, item)} ask={ask} compact /> : null}
          </li>
        ))}
      </ul>
    </Section>
  )
}

/** "Read more", closed at first: where it sits, why its level, who it reaches, what to watch and what it holds. */
function More({ more, expanded = false }: { more: ReadMore; expanded?: boolean }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      {!expanded && <button type="button" className="rv-step-more" aria-expanded={open} onClick={() => setOpen((shown) => !shown)}>
        {open ? 'Read less' : 'Read more'}
        {open ? <ChevronUp aria-hidden="true" /> : <ChevronDown aria-hidden="true" />}
      </button>}
      {expanded || open ? (
        <div className="rv-step-details">
          {more.where ? <p className="rv-step-where">{more.where}</p> : null}
          {more.level ? (
            <Section title={more.level.title}>
              <ul className="rv-step-list">
                {more.level.reasons.map((reason) => (
                  <li key={reason}>{reason}</li>
                ))}
              </ul>
            </Section>
          ) : null}
          {more.blind.map((note) => (
            <Line key={note} text={note} className="rv-step-line rv-step-quiet" />
          ))}
          {more.reaches ? (
            <Section title="Who it reaches">
              <p className="rv-step-fact">{more.reaches}</p>
            </Section>
          ) : null}
          {more.watch.length > 0 ? (
            <Section title="What to watch">
              <ul className="rv-step-list">
                {more.watch.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            </Section>
          ) : null}
          {more.holds.length > 0 ? (
            <Section title="What it holds">
              <ul className="rv-step-list">
                {more.holds.map((member) => (
                  <li key={member.name}>
                    <code>{member.name}</code> {member.what}
                  </li>
                ))}
              </ul>
            </Section>
          ) : null}
          {more.facts.map((fact) =>
            fact.tone === 'quiet' ? (
              <Line key={fact.key} text={fact.text} className="rv-step-line rv-step-quiet" />
            ) : (
              <p key={fact.key} className="rv-step-fact" data-tone={fact.tone}>
                {fact.text}
              </p>
            ),
          )}
        </div>
      ) : null}
    </>
  )
}

/**
 * Where changed code is run from (spec 055), on one line under the bottom line and only for changed code: the origin
 * with its kind, each call on the way to the code's own caller, each a press that goes to it (B comes back), and how
 * many other ways in there are; or why there is none. A long way shortens its names, each whole in its tooltip.
 */
function From({ trail, nodeOf, onGo }: { trail: Trail; nodeOf: CardGraph['nodeOf']; onGo: (id: string) => void }) {
  const hop = (id: string, at: number) => {
    const origin = at === 0 ? trail.origin : null
    const name = origin?.label ?? nodeOf.get(id)?.title ?? id
    const words = origin ? `${originWords(origin.kind)} ${name}` : name
    const parts = (
      <>
        {origin ? <span className="rv-step-hop-kind">{originWords(origin.kind)}</span> : null}
        {name}
      </>
    )
    // A hop the review has no node for is told, but there is nothing to go to.
    return nodeOf.has(id) ? (
      <button type="button" data-tip-use="origin" className="rv-step-hop pressable" title={`${words}. Go to it.`} onClick={() => onGo(id)}>
        {parts}
      </button>
    ) : (
      <span className="rv-step-hop" title={words}>
        {parts}
      </span>
    )
  }
  const [origin, ...calls] = trail.chain
  return (
    <div className="rv-step-way" aria-label="Where it is run from">
      <span className="rv-step-from-label">From</span>
      {trail.why != null ? (
        <span className="rv-step-from-why" title={trail.why}>
          {trail.why}
        </span>
      ) : origin == null ? (
        <span className="rv-step-from-why">
          <span className="rv-step-hop-kind">{originWords(trail.origin!.kind)}</span>
          It starts here.
        </span>
      ) : (
        <>
          {hop(origin, 0)}
          {calls.map((id, at) => (
            <Fragment key={id}>
              <ChevronRight className="rv-step-from-sep" aria-hidden="true" />
              {hop(id, at + 1)}
            </Fragment>
          ))}
          {trail.more > 0 ? (
            <span className="rv-step-from-more">
              +{trail.more} more {trail.more === 1 ? 'way' : 'ways'} in
            </span>
          ) : null}
        </>
      )}
    </div>
  )
}

/**
 * The tests of what is in focus, shown under how sure, under three headings always there (spec 055): There before,
 * Added or edited, and Removed, an empty one saying None. Each by name and result, a failed one first, and a press on one
 * shows its code without leaving the node. Its own tests come first, then those that reach it through a caller, each
 * saying which. Past four, the rest wait behind "Show N more", each heading keeping one of its own while there is room.
 * A model in focus says what TLC said of it at the reviewed head, under them.
 */
function Tests({ tests, models, code, onShow }: { tests: readonly FocusTest[]; models: readonly ModelLine[]; code: string | null; onShow: (id: string) => void }) {
  const [all, setAll] = useState(false)
  const split = splitTests(tests)
  // One test behind a button would take the room of its own row: the list folds only when it hides two or more.
  const folds = tests.length > TESTS_SHOWN + 1
  const shown = folds && !all ? firstTests(split, TESTS_SHOWN) : null
  return (
    <section className="rv-step-tests" aria-label="Tests">
      {TEST_HEADINGS.map(([key, words]) => {
        const listed = split[key]
        const rows = shown ? listed.filter((test) => shown.has(test.id)) : listed
        return (
          <div key={key} className="rv-step-tests-group" aria-label={words}>
            <h5 className="rv-step-tests-heading">
              <span>{words}</span>
              <span className="rv-step-tests-count">{listed.length === 0 ? 'None' : listed.length}</span>
            </h5>
            {rows.length > 0 ? (
              <ul className="rv-step-tests-rows">
                {rows.map((test) => {
                  const result = statusOf(test)
                  const through = test.through ? `through ${test.through}` : null
                  return (
                    <li key={test.id}>
                      <button type="button" className="rv-tests-row" data-current={code === test.id} title={[test.summary, through].filter(Boolean).join(' · ')} onClick={() => onShow(test.id)}>
                        <result.icon className="rv-tests-icon" data-tone={result.tone} aria-hidden="true" />
                        <span className="rv-tests-name">
                          {test.title}
                          {through ? <span className="text-muted-foreground"> · {through}</span> : null}
                        </span>
                        <span className="rv-tests-result" data-tone={result.tone}>
                          {result.text}
                        </span>
                      </button>
                    </li>
                  )
                })}
              </ul>
            ) : null}
          </div>
        )
      })}
      {folds ? (
        <button type="button" className="rv-step-more" aria-expanded={all} onClick={() => setAll((open) => !open)}>
          {all ? 'Show fewer' : `Show ${tests.length - TESTS_SHOWN} more`}
          {all ? <ChevronUp aria-hidden="true" /> : <ChevronDown aria-hidden="true" />}
        </button>
      ) : null}
      {models.length > 0 ? (
        <ul className="rv-step-tests-rows" aria-label="Model checks">
          {models.map((model) => (
            <li key={model.spec}>
              <ModelRow model={model} />
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  )
}

const MODEL_ICON: Readonly<Record<Tone, LucideIcon>> = { ok: Check, bad: X, warn: TriangleAlert, live: LoaderCircle, quiet: Minus }

/**
 * One model's check on one line, which keeps its height as the check runs and ends. With a run, a press opens it beside
 * the review (spec 053), and closing it there gives the keyboard back here.
 */
function ModelRow({ model }: { model: ModelLine }) {
  const store = useSessionStore()
  const reduced = useReduced()
  const open = useSession((session) => session.proof)
  const Icon = MODEL_ICON[model.tone]
  const words = model.run ? rowWords(open, model.run) : ''
  const parts = (
    <>
      <Icon className={cn('rv-tests-icon', model.tone === 'live' && !reduced && 'animate-spin')} data-tone={model.tone} aria-hidden="true" />
      <span className="rv-tests-name">{model.text}</span>
      <span className="rv-tests-result">{words}</span>
    </>
  )
  if (!model.run) {
    return (
      <div className="rv-tests-row" data-model="" title={`${model.text}. No run details are available here.`}>
        {parts}
      </div>
    )
  }
  const run = model.run
  const from = `card:${model.spec}`
  return (
    <button
      type="button"
      className="rv-tests-row"
      data-model=""
      data-proof-from={from}
      aria-expanded={words === 'Close run'}
      title={`${model.text}. hobkin ran this check itself. ${words === 'Close run' ? 'Open beside the review: press to close it (Esc).' : 'Opens it beside the review.'}`}
      onClick={() => pressRow(store.getState(), run, from)}
    >
      {parts}
    </button>
  )
}

export function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="rv-step-section" aria-label={title}>
      <h4>{title}</h4>
      {children}
    </section>
  )
}

/** One line of words, the whole of them in its tooltip. */
const Line = ({ text, className = 'rv-step-line' }: { text: string; className?: string }) => (
  <p className={className} title={text}>
    {text}
  </p>
)
