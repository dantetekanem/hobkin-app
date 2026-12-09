import { Cpu, Gauge, Layers3, PencilLine, ScanSearch, Timer, type LucideIcon } from 'lucide-react'
import { memo, useLayoutEffect, useRef, type CSSProperties, type KeyboardEvent, type ReactNode, type RefObject } from 'react'
import type { RunChild } from '#shared/protocol/snapshot.ts'
import { Popover } from '@base-ui/react/popover'
import { Kbd } from '@/components/ui/kbd.tsx'
// The moving dots after what a running agent is doing (`aa-dots`).
import '@/features/agent-activity/agent-activity.css'
import { useNow } from '@/features/chat/use-now.ts'
import { useModelChoices } from '@/features/tiers/models.ts'
import { ChildHood } from '@/features/work/ChildAgents.tsx'
import { describeChild } from '@/features/work/child-summary.ts'
import { cn } from '@/lib/utils.ts'
import { activityHeader, activityLine, agentName, MOST_ROWS, stepAgent, stillOut, type ActivityAgent, type ActivityLine } from './activity.ts'
import { describeTeamsAgent, type ShownTeamsAgent } from './rules.ts'
import { controlKey } from './control-keys.ts'
import { SubagentControls } from './SubagentControls.tsx'
import { faceHue, TeamsAgentBody, TeamsFace } from './TeamsAgentBody.tsx'
import { closeNavigator, moveNavigator, openNavigator, useNavigator, useSubagents, type NavigatorOpen } from './use-activity.ts'

interface SubagentActivityProps {
  /** The agent whose agents these are, as the window names it: a run's id, `hobkin:<id>`, or `MAIN_ACTIVITY`. */
  agentId: string
  hue: number
  owner?: string
  /** Its name, which the navigator's way back says. */
  name: string
  /** Down from its input opens the navigator, so the heading says so. hobkin's mind has no input of its own. */
  keys?: boolean
  className?: string
}

/**
 * An agent's agents under its input, as pi-extended-teams draws them under Pi's editor (046-teams-layer). The user,
 * 2026-11-27: "behind the input, showing a quick status update, tokens used, how long is running, if press down i can
 * see more in the screen like floating ... not the pill". A heading with how many are out, then one row each: its face
 * and name, what it is doing, and chips for the model and level it runs on, its tier, how long it has been out and what
 * its context holds. Down from the agent's empty input, or a click on a row, opens the navigator floating over the page.
 *
 * A custom window can control its live pi-extended-teams agents; hobkin's own helpers share the list as they shared the
 * header's lines. An agent with none draws nothing. It sits in the input's part, so it draws again only when what it
 * shows changes, never for a key typed in the input.
 */
export const SubagentActivity = memo(SubagentActivityView)

function SubagentActivityView({ agentId, owner, hue, name, keys = true, className }: SubagentActivityProps) {
  const open = useNavigator((state) => (state.open?.agent === agentId ? state.open : null))
  const agents = useSubagents(agentId)
  usePublishedRows(agentId, agents)

  if (!agents.length) return null
  return (
    <AgentNavigator
      agents={agents}
      open={open}
      owner={owner}
      agentId={agentId}
      hue={hue}
      name={name}
      keys={keys}
      className={className}
      onOpen={(at, from) => openNavigator(agentId, { at, from })}
    />
  )
}

/** Tells the navigator which agents this strip draws, so Down in the input can open it. With none, or gone, it closes what it opened. */
function usePublishedRows(agentId: string, agents: readonly ActivityAgent[]) {
  const key = agents.map((agent) => agent.id).join('\n')

  useLayoutEffect(() => {
    const ids = key ? key.split('\n') : []
    useNavigator.setState((state) => ({
      rows: { ...state.rows, [agentId]: ids },
      open: state.open?.agent === agentId && ids.length === 0 ? null : state.open,
    }))
  }, [agentId, key])

  useLayoutEffect(() => {
    return () => {
      useNavigator.setState((state) => {
        const rows = { ...state.rows }
        delete rows[agentId]
        return { rows, open: state.open?.agent === agentId ? null : state.open }
      })
    }
  }, [agentId])
}

/** An agent's own color, as its face is tinted: its name. */
const tint = (hue: number): CSSProperties => ({ color: `oklch(var(--agent-l, 0.62) 0.11 ${hue})` })

/** Each agent keeps its face's hue by its name, so it keeps its color as it moves in the list. */
const agentHue = (pageHue: number, agent: ActivityAgent) => faceHue(pageHue, agentName(agent))

/** Everything a row knows, for a hover and a screen reader. */
function describe(agent: ActivityAgent, line: ActivityLine): string {
  const told = agent.kind === 'teams' ? describeTeamsAgent(agent.teams, Date.now()) : describeChild(agent.helper)
  if (!line.context) return told
  const share = line.context.share === undefined ? '' : `, ${line.context.share}% of its window`
  return `${told}; its context holds ${line.context.tokens} tokens${share}`
}

/*
 * The rows share one grid. Faces, names and what each is doing take the left, the text the room that is left over. Each
 * kind of chip has a column of its own on the right, as wide as its widest chip down the list, and each chip is as
 * wide as its words and keeps to its column's right edge, so the chips line up at the right with no empty room in them
 * (the user, 2026-11-27: "the badges should align (they in the right, text in the left), and they should not have
 * useless gap, like in seconds"). A column no row has anything for takes no room. On a narrow page the model and the
 * tier give way first.
 */
const LIST = 'grid grid-cols-[auto_minmax(0,max-content)_minmax(0,1fr)_auto_auto_auto_auto] gap-y-px'
const MODEL_CELL = 'col-start-4 hidden @3xl:flex'
const TIER_CELL = 'col-start-5 hidden @2xl:flex'
const TIME_CELL = 'col-start-6 flex'
const CONTEXT_CELL = 'col-start-7 flex'

/** A chip of a row, drawn as the GitHub page draws a stack's layer: an icon and its words in a rounded pill. */
const CHIP =
  'inline-flex h-[22px] shrink-0 items-center gap-1 rounded-full bg-surface-2 px-2 font-heading text-[11.5px] font-medium whitespace-nowrap tabular-nums [&_svg]:size-3 [&_svg]:shrink-0'

/** One part as a chip at its column's right, or nothing when hobkin does not know it. */
function Chip({ icon: Icon, cell, shown, className, children }: { icon: LucideIcon; cell: string; shown: boolean; className?: string; children: ReactNode }) {
  return (
    <span className={cn(cell, 'justify-end', shown && 'pl-1.5')}>
      {shown ? (
        <span className={cn(CHIP, className)}>
          <Icon aria-hidden="true" className="text-muted-foreground" />
          {children}
        </span>
      ) : null}
    </span>
  )
}

/** A teams tier says what kind of work it is: reading or writing. One of hobkin's tiers is only a level. */
function tierIcon(tier: string): LucideIcon {
  if (tier.startsWith('read')) return ScanSearch
  if (tier.startsWith('write')) return PencilLine
  return Layers3
}

/** pi-extended-teams warns at 75% and 90% of the window. */
function contextTone(share: number | undefined): string {
  if (share === undefined || share < 75) return ''
  return share < 90 ? 'text-warn-fg' : 'text-bad-fg'
}

/** The chips at the row's right, each in its own column. */
function Chips({ line }: { line: ActivityLine }) {
  const share = line.context?.share
  return (
    <>
      <Chip icon={Cpu} cell={MODEL_CELL} shown={line.model !== ''}>
        {line.model}
        {line.level ? <span className="text-muted-foreground">· {line.level}</span> : null}
      </Chip>
      <Chip icon={tierIcon(line.tier)} cell={TIER_CELL} shown={line.tier !== ''}>
        {line.tier}
      </Chip>
      <Chip icon={Timer} cell={TIME_CELL} shown={line.elapsed !== ''}>
        {line.elapsed}
      </Chip>
      <Chip icon={Gauge} cell={CONTEXT_CELL} shown={line.context !== null} className={contextTone(share)}>
        {line.context?.tokens}
        {share !== undefined ? <span className={contextTone(share) || 'text-muted-foreground'}>· {share}%</span> : null}
      </Chip>
    </>
  )
}

/** Its face, as hobkin draws an agent: a running one moves, and an ended one wears its mark. */
function AgentFace({ agent, hue }: { agent: ActivityAgent; hue: number }) {
  if (agent.kind === 'teams') return <TeamsFace agent={agent.teams} hue={hue} size={16} />
  return <ChildHood child={agent.helper} hue={agentHue(hue, agent)} size={16} />
}

/**
 * Its own words read a little softer than the page's text (the user, 2026-11-27: "a bit darker", then "more darker"); what it was asked, its
 * tool or its standing read quieter, and a failure in red.
 */
function doingTone(line: ActivityLine): string {
  if (line.tone === 'bad') return 'text-bad-fg'
  return line.ownWords ? 'text-foreground/50' : 'text-muted-foreground'
}

/**
 * What it is doing. While it runs, three dots that light in turn end it (the user: "have an … animated at the end, so we
 * see movement"). They stand where words cut short would end with "…", so a running row's words are cut plain.
 */
function Doing({ line }: { line: ActivityLine }) {
  const running = line.tone === 'live'
  return (
    <span className={cn('col-start-3 flex min-w-0 items-baseline pr-1.5 pl-2.5', doingTone(line))}>
      <span className={cn('min-w-0 truncate', running && '[text-overflow:clip]')}>{line.doing}</span>
      {running ? (
        <span aria-hidden="true" className="aa-dots shrink-0">
          <span>.</span>
          <span>.</span>
          <span>.</span>
        </span>
      ) : null}
    </span>
  )
}

interface RowProps {
  agent: ActivityAgent
  line: ActivityLine
  hue: number
  /** The one the navigator shows. */
  current?: boolean
  tabIndex?: number
  rowRef?: RefObject<HTMLButtonElement | null>
  onSelect: (from: HTMLElement) => void
}

/** One agent: its face and name, what it is doing, and its chips. A click opens it in the navigator. */
function AgentRow({ agent, line, hue, current = false, tabIndex, rowRef, onSelect }: RowProps) {
  return (
    <button
      ref={rowRef}
      tabIndex={tabIndex}
      type="button"
      data-agent-navigator-row={agent.id}
      aria-current={current || undefined}
      title={describe(agent, line)}
      onClick={(event) => onSelect(event.currentTarget)}
      className={cn(
        'col-span-full grid h-7 grid-cols-subgrid items-center rounded-lg px-1.5 text-left text-[12.5px] outline-none transition-colors duration-[140ms] ease-[ease] hover:bg-tone-1 focus-visible:[box-shadow:0_0_0_2px_var(--hb-focus)]',
        current && 'bg-tone-2 hover:bg-tone-2',
      )}
    >
      <span className="col-start-1">
        <AgentFace agent={agent} hue={hue} />
      </span>
      <span className="col-start-2 max-w-[11.25rem] truncate pl-2.5 font-medium" style={tint(agentHue(hue, agent))}>
        {line.name}
      </span>
      <Doing line={line} />
      <Chips line={line} />
    </button>
  )
}

interface RowsProps {
  agents: readonly ActivityAgent[]
  hue: number
  label: string
  chosen?: string
  chosenRow?: RefObject<HTMLButtonElement | null>
  onSelect: (at: string, from: HTMLElement) => void
}

/** The rows, each on the clock: only they tick, once a second while one is out. */
function AgentRows({ agents, hue, label, chosen, chosenRow, onSelect }: RowsProps) {
  const list = useRef<HTMLUListElement>(null)
  useLayoutEffect(() => {
    const viewport = list.current
    if (!viewport) return
    if (!chosen) {
      viewport.scrollTop = 0
      return
    }
    const row = chosenRow?.current?.getBoundingClientRect()
    const bounds = viewport.getBoundingClientRect()
    if (viewport.scrollHeight <= viewport.clientHeight) return
    if (row && row.bottom > bounds.bottom) viewport.scrollTop += row.bottom - bounds.bottom
    else if (row && row.top < bounds.top) viewport.scrollTop -= bounds.top - row.top
  }, [chosen, chosenRow])
  const models = useModelChoices()
  const now = useNow(agents.some(stillOut), 1000)
  return (
    <ul
      ref={list}
      aria-label={label}
      onMouseDown={(event) => { if (chosen && event.button === 0) event.preventDefault() }}
      style={{ maxHeight: `calc(${MOST_ROWS * 1.75}rem + ${MOST_ROWS - 1}px)` }}
      className={cn(LIST, '[scrollbar-width:none]', chosen ? 'overflow-y-auto' : 'overflow-hidden')}
    >
      {agents.map((agent, index) => {
        const current = agent.id === chosen
        return (
          <li key={agent.id} className="col-span-full grid grid-cols-subgrid">
            <AgentRow
              agent={agent}
              line={activityLine(agent, now, models)}
              hue={hue}
              current={current}
              tabIndex={!chosen && index >= MOST_ROWS ? -1 : undefined}
              rowRef={current ? chosenRow : undefined}
              onSelect={(from) => onSelect(agent.id, from)}
            />
          </li>
        )
      })}
    </ul>
  )
}

interface StripProps {
  agents: readonly ActivityAgent[]
  hue: number
  keys: boolean
  onOpen: (at: string, from: HTMLElement) => void
  className?: string
}

/** A helper's own: how it stands and what it runs on. hobkin keeps none of its steps. */
function HelperBody({ child, hue }: { child: RunChild; hue: number }) {
  return (
    <div className="flex items-start gap-3 text-[13px] leading-snug">
      <ChildHood child={child} hue={hue} size={30} />
      <div className="min-w-0 flex-1">
        <p>{describeChild(child)}.</p>
        <p className="mt-2 text-muted-foreground">One of hobkin's own helpers. hobkin keeps none of a helper's steps, so there is nothing more of its work to show.</p>
      </div>
    </div>
  )
}

/** Where hobkin read a subagent from, and that it only shows it. */
function sourceNote(agent: ShownTeamsAgent): string {
  if (agent.from === 'claude') return 'From Claude Code’s own stream of the run.'
  if (agent.from === 'antigravity') return 'Read from Antigravity’s subagent transcript.'
  return agent.from === 'teams' ? 'Read from pi-extended-teams’ own files.' : 'From the run’s own calls to pi-extended-teams.'
}

const NAVIGATOR_KEYS: readonly { key: string; does: string }[] = [
  { key: '↑', does: 'previous' },
  { key: '↓', does: 'next agent' },
  { key: '←→', does: 'agent' },
  { key: 'PgUp PgDn', does: 'scroll' },
  { key: 'End', does: 'follow' },
  { key: 'esc', does: 'back' },
]

/** Near the bottom counts as at the bottom, so new steps keep it there. */
const atBottom = (element: HTMLElement) => element.scrollHeight - element.scrollTop - element.clientHeight < 24

interface NavigatorProps extends StripProps {
  agentId: string
  owner?: string
  open: NavigatorOpen | null
  name: string
}

/** Only the detail body is portalled. The agents keep their grid under the input. */
function AgentNavigator({ agents, open, owner, agentId, hue, name, keys, onOpen, className }: NavigatorProps) {
  const chosen = open ? agents.find((agent) => agent.id === open.at) : undefined
  useLayoutEffect(() => { if (open && !chosen) closeNavigator() }, [open, chosen])
  const controls = useRef<HTMLDivElement>(null)
  const strip = useRef<HTMLElement>(null)
  const chosenRow = useRef<HTMLButtonElement>(null)
  const body = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  const from = useRef<HTMLElement | null>(null)
  if (open) from.current = open.from
  const side = open?.side ?? from.current?.closest<HTMLElement>('[data-canvas-surface]')
  useLayoutEffect(() => {
    follow.current = true
  }, [chosen?.id])

  // While following, what arrives stays in sight.
  useLayoutEffect(() => {
    const scroller = body.current
    if (scroller && follow.current) scroller.scrollTop = scroller.scrollHeight
  })

  const move = (step: 1 | -1, round = false) => {
    const ids = agents.map((agent) => agent.id)
    const next = stepAgent(ids, chosen?.id ?? null, step, round)
    if (next === null) closeNavigator()
    else moveNavigator(next)
  }

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (!open) return
    // Events from the portalled body also bubble through this strip.
    event.stopPropagation()
    if (event.metaKey || event.ctrlKey || event.altKey) return

    const key = controlKey(event.nativeEvent)
    if (key && controls.current) {
      event.preventDefault()
      controls.current.querySelector<HTMLButtonElement>(`[data-agent-key="${key}"]`)?.click()
      return
    }

    const scroller = body.current
    switch (event.key) {
      case 'ArrowDown':
        move(1)
        break
      case 'ArrowUp':
        move(-1)
        break
      case 'ArrowRight':
        move(1, true)
        break
      case 'ArrowLeft':
        move(-1, true)
        break
      case 'PageDown':
        scroller?.scrollBy({ top: scroller.clientHeight * 0.9 })
        break
      case 'PageUp':
        scroller?.scrollBy({ top: -scroller.clientHeight * 0.9 })
        break
      case 'Home':
        scroller?.scrollTo({ top: 0 })
        break
      case 'End':
        follow.current = true
        scroller?.scrollTo({ top: scroller.scrollHeight })
        break
      case 'Escape':
        closeNavigator()
        break
      default:
        return
    }
    event.preventDefault()
  }

  return (
    <section ref={strip} data-agent-navigator-strip={agentId} aria-label="Agent activity" onKeyDown={onKeyDown} className={cn('@container pt-1.5', className)}>
      <p className="flex h-6 items-center gap-2 px-1.5 text-[12px]">
        <span className="font-medium">Agent activity</span>
        <span className="text-muted-foreground tabular-nums">{activityHeader(agents)}</span>
        {keys && <span className="ml-auto flex items-center gap-1 text-[11.5px] text-muted-foreground"><Kbd className="h-4 min-w-4 px-1 text-[10.5px]">↓</Kbd> navigate</span>}
      </p>
      <AgentRows agents={agents} hue={hue} label="Its agents, running ones first" chosen={chosen?.id} chosenRow={chosenRow}
        onSelect={(at, target) => open ? moveNavigator(at) : onOpen(at, target)} />
      {agents.length > MOST_ROWS && <p className="flex h-6 items-center px-1.5 text-[12px] text-muted-foreground">
        {open ? 'Scroll for more agents' : `${agents.length - MOST_ROWS} more in the navigator`}
      </p>}
      <Popover.Root open={Boolean(chosen)} onOpenChange={(next, details) => {
        if (next) return
        const target = details.event.target
        if (details.reason === 'outside-press' && target instanceof Node && strip.current?.contains(target)) return
        if (details.reason === 'focus-out' && strip.current?.contains(document.activeElement)) return
        closeNavigator()
      }}>
        <Popover.Portal container={side ?? undefined} className={cn('pointer-events-none inset-0 z-[60] @container', side ? 'absolute' : 'fixed')}>
          <Popover.Positioner anchor={strip} side="top" collisionBoundary={side ?? undefined}
            collisionAvoidance={{ side: 'none', align: 'shift' }} collisionPadding={8}>
            <Popover.Popup data-ui-drive-overlay="popover" data-agent-navigator-owner={agentId} data-agent-navigator-child={chosen?.id} aria-label="Agent navigation" initialFocus={body} finalFocus={() => from.current?.isConnected ? from.current : false}
              className="pointer-events-auto flex h-(--available-height) max-h-[95dvh] w-[95cqw] flex-col overflow-hidden rounded-[22px] bg-popover text-[12.5px] text-popover-foreground shadow-panel ring-1 ring-foreground/10 outline-none">
              {chosen && <>
                <button type="button" onClick={closeNavigator} className="self-start px-4 py-2 text-muted-foreground hover:text-foreground">↑ {name}</button>
                <p className="flex shrink-0 flex-wrap items-center gap-x-2.5 gap-y-1 border-t border-border px-4 py-2 text-[11.5px] text-muted-foreground">
                  {NAVIGATOR_KEYS.map(({ key, does }) => (
                    <span key={does} className="flex items-center gap-1">
                      <Kbd>{key}</Kbd>
                      {does}
                    </span>
                  ))}
                </p>
                <div
                  ref={body}
                  tabIndex={0}
                  aria-label={`What ${agentName(chosen)} did`}
                  onScroll={(event) => (follow.current = atBottom(event.currentTarget))}
                  className="scroll-quiet min-h-0 flex-1 overflow-y-auto overscroll-contain border-t border-border px-4 py-3 outline-none"
                >
                  {chosen.kind === 'teams' ? (
                    <TeamsAgentBody agent={chosen.teams} hue={hue} runName={name} now={Date.now()} />
                  ) : (
                    <HelperBody child={chosen.helper} hue={agentHue(hue, chosen)} />
                  )}
                </div>
                {owner && chosen.kind === 'teams' && chosen.teams.state === 'running' && chosen.teams.lifecycle &&
                  <SubagentControls key={`${chosen.id}:${chosen.teams.lifecycle}`} owner={owner} agent={chosen.teams} controls={controls} focusBody={() => body.current?.focus()} />}
                {chosen.kind === 'teams' ? <p className="shrink-0 border-t border-border px-4 py-2 text-[11.5px] text-muted-foreground">{sourceNote(chosen.teams)}</p> : null}
              </>}
            </Popover.Popup>
          </Popover.Positioner>
        </Popover.Portal>
      </Popover.Root>
    </section>
  )
}
